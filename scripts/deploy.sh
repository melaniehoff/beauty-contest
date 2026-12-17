#!/bin/bash
# Publishes Beauty Contest to https://beautycontest.melaniehoff.com.
# Copies the project to the droplet, runs it as a background service, and
# checks that it answers. YunoHost's "redirect" app (proxy mode) points the
# subdomain at it; that part is set up once, see README.
set -euo pipefail
cd "$(dirname "$0")/.."

SERVER=root@melaniehoff.com
APP=/opt/beauty-contest
PORT=4620

# Uses the Node that recursynonym's deploy already installed on the server.
NODE=/opt/recursynonym-node/bin/node

# Saved rounds (data/) stay on the server and are never overwritten.
rsync -az --delete --exclude .git --exclude .DS_Store --exclude data/ ./ "$SERVER:$APP/"

ssh "$SERVER" bash -s <<REMOTE
set -euo pipefail
if [ ! -x $NODE ]; then
  echo "Node is missing at $NODE (recursynonym's deploy installs it)."
  exit 1
fi
if ! systemctl is-active --quiet beauty-contest && ss -ltn | grep -q ":$PORT "; then
  echo "Port $PORT is already used by something else on the server. Nothing was started."
  exit 1
fi
mkdir -p $APP/data
id beautycontest >/dev/null 2>&1 || useradd --system --home-dir $APP --shell /usr/sbin/nologin beautycontest
chown -R beautycontest:beautycontest $APP
sed "s#NODE_PATH#$NODE#" $APP/deploy/beauty-contest.service > /etc/systemd/system/beauty-contest.service
systemctl daemon-reload
systemctl enable beauty-contest >/dev/null 2>&1
systemctl restart beauty-contest
for i in 1 2 3 4 5 6 7 8 9 10; do
  sleep 1
  curl -fsS -o /dev/null http://127.0.0.1:$PORT/ 2>/dev/null && { echo "Server is running."; exit 0; }
done
journalctl -u beauty-contest -n 20 --no-pager
exit 1
REMOTE
echo "Published. Live at https://beautycontest.melaniehoff.com once the subdomain is set up."

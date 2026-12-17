# Beauty Contest

A multiplayer guessing game by Melanie Hoff (2016, updated 2026). Everyone picks a number from 0 to 100, and whoever is closest to half of the average wins.

Run it with `npm start` and open http://localhost:9999. Each address with `?room=` is its own game.

Publish with `npm run deploy`. It runs as the `beauty-contest` service on port 4620, behind a YunoHost redirect app in proxy mode. Rounds are saved in `data/rounds.jsonl` on the server.

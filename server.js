var http = require('http');
var fs = require('fs');
var path = require('path');
var url = require('url');

var PORT = process.env.PORT || 9999;
var PUBLIC_DIR = path.join(__dirname, 'public');
var DATA_DIR = path.join(__dirname, 'data');
var ROUNDS_FILE = path.join(DATA_DIR, 'rounds.jsonl');

var MAX_PLAYERS = 300;
var MAX_NAME = 40;
var RESULT_KEPT_MS = 10 * 60 * 1000;
var ROOM_KEPT_MS = 6 * 60 * 60 * 1000;

var TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.js': 'application/javascript; charset=utf-8',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.gif': 'image/gif',
	'.ico': 'image/x-icon'
};

var httpServer = http.createServer(requestHandler);
httpServer.listen(PORT, process.env.HOST);

function requestHandler(req, res) {
	var pathname = url.parse(req.url).pathname;
	if (pathname === '/') pathname = '/index.html';

	var file = path.basename(pathname);
	var type = TYPES[path.extname(file)];
	if (!type || pathname !== '/' + file) {
		res.writeHead(404);
		return res.end('Not found');
	}

	fs.readFile(path.join(PUBLIC_DIR, file), function (err, data) {
		if (err) {
			res.writeHead(404);
			return res.end('Not found');
		}
		res.writeHead(200, { 'Content-Type': type });
		res.end(data);
	});
}

var io = require('socket.io')(httpServer);

// One game per room. A room is whatever comes after ?room= in the url.
var rooms = {};

function getRoom(code) {
	if (!rooms[code]) {
		rooms[code] = { guesses: {}, order: [], sockets: {}, last: null, touched: Date.now() };
	}
	return rooms[code];
}

function cleanRoomCode(code) {
	code = String(code || '').toLowerCase();
	return /^[a-z0-9-]{1,32}$/.test(code) ? code : null;
}

function cleanPlayerId(id) {
	id = String(id || '');
	return /^[a-zA-Z0-9]{8,40}$/.test(id) ? id : null;
}

function playerNames(room) {
	return room.order.map(function (id) { return room.guesses[id].name; });
}

function round1(n) {
	return Math.round(n * 10) / 10;
}

// The winner is whoever is closest to half of the average.
// Equally close guesses share a place, so two people can both win.
function playRound(room) {
	var entries = room.order.map(function (id) {
		return { id: id, name: room.guesses[id].name, guess: room.guesses[id].guess };
	});

	var total = 0;
	for (var i = 0; i < entries.length; i++) total += entries[i].guess;
	var avg = total / entries.length;
	var rightAnswer = avg * (1 / 2);

	entries.forEach(function (e) { e.distance = Math.abs(rightAnswer - e.guess); });
	entries.sort(function (a, b) { return a.distance - b.distance; });
	for (var j = 0; j < entries.length; j++) {
		var tied = j > 0 && Math.abs(entries[j].distance - entries[j - 1].distance) < 1e-9;
		entries[j].rank = tied ? entries[j - 1].rank : j + 1;
	}

	return { total: total, average: avg, rightAnswer: rightAnswer, entries: entries };
}

function saveRound(code, result) {
	var line = JSON.stringify({
		time: new Date().toISOString(),
		room: code,
		players: result.entries.length,
		total: round1(result.total),
		average: round1(result.average),
		rightAnswer: round1(result.rightAnswer),
		guesses: result.entries.map(function (e) {
			return { name: e.name, guess: e.guess, rank: e.rank };
		})
	}) + '\n';

	fs.mkdir(DATA_DIR, { recursive: true }, function () {
		fs.appendFile(ROUNDS_FILE, line, function (err) {
			if (err) console.log('could not save the round: ' + err.message);
		});
	});
}

function resultFor(result, playerId) {
	var you = -1;
	var entries = result.entries.map(function (e, i) {
		if (e.id === playerId) you = i;
		return { name: e.name, guess: e.guess, rank: e.rank };
	});
	return {
		roundId: result.roundId,
		total: result.total,
		average: result.average,
		rightAnswer: result.rightAnswer,
		entries: entries,
		you: you
	};
}

console.log('listening on port ' + PORT);

io.on('connection', function (socket) {
	var code = null;
	var playerId = null;

	socket.on('join', function (data) {
		data = data || {};
		var newCode = cleanRoomCode(data.room);
		var newId = cleanPlayerId(data.playerId);
		if (!newCode || !newId) return;

		if (code && rooms[code]) {
			delete rooms[code].sockets[socket.id];
			socket.leave(code);
		}

		code = newCode;
		playerId = newId;
		var room = getRoom(code);
		room.sockets[socket.id] = playerId;
		room.touched = Date.now();
		socket.join(code);

		socket.emit('room', {
			players: playerNames(room),
			youGuessed: !!room.guesses[playerId]
		});

		var last = room.last;
		if (last && Date.now() - last.time < RESULT_KEPT_MS && data.lastSeen !== last.roundId) {
			var wasIn = last.entries.some(function (e) { return e.id === playerId; });
			if (wasIn && !room.guesses[playerId]) socket.emit('result', resultFor(last, playerId));
		}
	});

	socket.on('guess', function (guess, name) {
		if (!code || !rooms[code]) return;
		var room = rooms[code];

		guess = parseFloat(guess);
		name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
		if (isNaN(guess) || !name) return;
		if (guess > 100) guess = 100;
		if (guess < 0) guess = 0;

		if (!room.guesses[playerId]) {
			if (room.order.length >= MAX_PLAYERS) return;
			room.order.push(playerId);
		}
		room.guesses[playerId] = { name: name, guess: guess };
		room.touched = Date.now();

		console.log('[' + code + '] Received a guess from ' + name + ' of ====> ' + guess);
		io.to(code).emit('players', playerNames(room));
	});

	socket.on('start', function () {
		if (!code || !rooms[code]) return;
		var room = rooms[code];
		if (!room.guesses[playerId]) return;

		var result = playRound(room);
		result.roundId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
		result.time = Date.now();

		console.log('[' + code + '] Total: ' + round1(result.total).toFixed(1));
		console.log('[' + code + '] Average: ' + round1(result.average).toFixed(1));
		console.log('[' + code + '] Best Possible Answer: ' + round1(result.rightAnswer).toFixed(1));
		console.log('[' + code + '] ' + result.entries[0].name + ' won!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!');

		saveRound(code, result);

		room.last = result;
		room.guesses = {};
		room.order = [];
		room.touched = Date.now();

		Object.keys(room.sockets).forEach(function (socketId) {
			io.to(socketId).emit('result', resultFor(result, room.sockets[socketId]));
		});
	});

	socket.on('disconnect', function () {
		if (code && rooms[code]) delete rooms[code].sockets[socket.id];
	});
});

setInterval(function () {
	Object.keys(rooms).forEach(function (code) {
		var room = rooms[code];
		var empty = Object.keys(room.sockets).length === 0;
		if (empty && Date.now() - room.touched > ROOM_KEPT_MS) delete rooms[code];
	});
}, 10 * 60 * 1000);

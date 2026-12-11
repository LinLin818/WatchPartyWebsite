const express = require("express");
require("dotenv").config();  
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const cookieParser = require("cookie-parser");
const { Server } = require("socket.io");
const { pool, initDb } = require("./db");

const app = express();
const server = http.createServer(app);

//recovery for when solo watcher refreshes
const io = new Server(server, {
    connectionStateRecovery: {
        maxDisconnectionDuration: 60 * 1000,
        skipMiddlewares: false
    }
});

const roomPlayback = new Map();

function resetPlayback(roomId) {
  roomPlayback.set(roomId, { time: 0, playing: true, updatedAt: Date.now() });
}

function getEstimatedTime(roomId) {
  const p = roomPlayback.get(roomId);
  if (!p) return 0;
  return p.playing ? p.time + (Date.now() - p.updatedAt) / 1000 : p.time;
}

const port = 3000;
const hostname = "localhost";

// ---------- Temporary usernames ----------
const COOKIE_NAME = "username";
const NAME_TTL_MS = 24 * 60 * 60 * 1000; 
const cookieSecret = process.env.COOKIE_SESSION || crypto.randomBytes(32).toString("hex");
const cookieMiddleware = cookieParser(cookieSecret);

 
const ADJECTIVES = [
  "Happy", "Sleepy", "Brave", "Clever", "Sneaky", "Fuzzy", "Swift", "Quiet",
  "Lucky", "Cosmic", "Spicy", "Chill", "Bouncy", "Mighty", "Witty", "Shiny",
];
const ANIMALS = [
  "Panda", "Otter", "Fox", "Koala", "Falcon", "Tiger", "Penguin", "Llama",
  "Badger", "Dolphin", "Raccoon", "Owl", "Gecko", "Moose", "Hedgehog", "Wolf",
];

function generateUsername() {
  const adj = ADJECTIVES[crypto.randomInt(ADJECTIVES.length)];
  const animal = ANIMALS[crypto.randomInt(ANIMALS.length)];
  const num = crypto.randomInt(100, 1000); // 3 digits
  return `${adj}${animal}${num}`;
}
function setUsernameCookie(res, name) {
  res.cookie(COOKIE_NAME, name, {
    signed: true,     
    httpOnly: true, 
    sameSite: "lax",
    maxAge: NAME_TTL_MS,
  });
}
function assignNames(req, res, next) {
  let name = req.signedCookies[COOKIE_NAME];
  if (!name) {
    name = generateUsername();
    setUsernameCookie(res, name);
  }
  req.username = name;
  next();
}


app.use(express.json())
app.use(cookieMiddleware);
app.use(assignNames); 
app.use(express.static("public"));


app.get("/room/:roomId", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/api/username", (req, res) => {
  res.json({ username: req.username });
});
//names that users cannot name themselves
const RESERVED_NAMES = ["system", "guest", "admin"];

function nameTaken(name, ownName) {
  const lower = name.toLowerCase();
  if (ownName && ownName.toLowerCase() === lower) return false;
  for (const [, s] of io.sockets.sockets) {
    if (s.data.username && s.data.username.toLowerCase() === lower) return true;
  }
  return false;
}

// changing names
function applyRename(socketId, oldName, newName) {
  const s = socketId && io.sockets.sockets.get(socketId);
  if (!s || s.data.username !== oldName) return;
  s.data.username = newName;
  for (const room of s.rooms) {
    if (room !== s.id) {
      io.to(room).emit("receive-message", {
        user: "System",
        message: `${oldName} is now ${newName}`,
      });
    }
  }
}


app.post("/api/username/regenerate", (req, res) => {
  const oldName = req.username;
   let newName;
  do { newName = generateUsername(); } while (nameTaken(newName));
  setUsernameCookie(res, newName);
  applyRename(req.body && req.body.socketId, oldName, newName);
  res.json({ username: newName });
});



app.post("/api/username/set", (req, res) => {
  const oldName = req.username;
  const name = String((req.body && req.body.username) || "").trim();

  if (!name) {
    return res.status(400).json({ error: "Enter a name" });
  }
  if (RESERVED_NAMES.includes(name.toLowerCase())) {
    return res.status(400).json({ error: "That name is reserved" });
  }

  if (name === oldName) return res.json({ username: name });
  if (nameTaken(name, oldName)) {
    return res.status(409).json({ error: "That name is already in use" });
  }

  setUsernameCookie(res, name);
  applyRename(req.body && req.body.socketId, oldName, name);
  res.json({ username: name });
});

io.use((socket, next) => {
  cookieMiddleware(socket.request, {}, () => {
    const name = socket.request.signedCookies && socket.request.signedCookies[COOKIE_NAME];
    socket.data.username = name || generateUsername();
    next();
  });
});


//ranfom link
function generateRoomID(length = 10){
  const characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let roomID = "";

  for(let i = 0; i < length; i++){
    roomID += characters[crypto.randomInt(characters.length)];
  }

  return roomID;
}

const HISTORY_LIMIT = 50;

async function initHistoryTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS watch_history (
      id SERIAL PRIMARY KEY,
      room_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      title TEXT,
      watched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(
    "CREATE INDEX IF NOT EXISTS watch_history_room_idx ON watch_history (room_id, id DESC)"
  );
}
//Get Video History
async function getRoomHistory(roomId) {
  const res = await pool.query(
    `SELECT video_id, title, watched_at FROM watch_history
     WHERE room_id = $1 ORDER BY id DESC LIMIT $2`,
    [roomId, HISTORY_LIMIT]
  );
  return res.rows.map((row) => ({
    id: row.video_id,
    title: row.title || row.video_id,
    watchedAt: row.watched_at,
  }));
}

async function addToHistory(roomId, videoId) {
  const title = await youtubeTitleVideo(videoId);
  await pool.query(
    "INSERT INTO watch_history (room_id, video_id, title) VALUES ($1, $2, $3)",
    [roomId, videoId, title]
  );
}

async function broadcastHistory(roomId) {
  const history = await getRoomHistory(roomId);
  io.to(roomId).emit("history-updated", history);
}

async function getRoomState(roomId) {
  const roomRes = await pool.query(
    "SELECT id, current_video FROM rooms WHERE id = $1",
    [roomId]
  );
  if (roomRes.rowCount === 0) return null;

  const queueRes = await pool.query(
    "SELECT id, video_id, title FROM queue_items WHERE room_id = $1 ORDER BY id ASC",
    [roomId]
  );

  return {
    id: roomRes.rows[0].id,
    current: roomRes.rows[0].current_video,
    queue: queueRes.rows.map((row) => ({
      id: row.video_id,
      title: row.title || row.video_id,
    })),
  };
}


//Controll the state of broadcasting so everyone is synced together
async function broadcastState(roomId) {
  const state = await getRoomState(roomId);
  if(!state) return;
  io.to(roomId).emit("queue-updated", {
    current: state.current,
    queue: state.queue,
  });
}

async function playNext(roomId) {
  const client = await pool.connect();
  let nextVideoId = null;
  let finishedVideoId = null; 

  try {
    await client.query("BEGIN");
      const prevRes = await client.query(
      "SELECT current_video FROM rooms WHERE id = $1 FOR UPDATE",
      [roomId]
    );
    finishedVideoId = prevRes.rowCount > 0 ? prevRes.rows[0].current_video : null;
    const nextRes = await client.query(
      `DELETE FROM queue_items
       WHERE id = (
         SELECT id FROM queue_items
         WHERE room_id = $1
         ORDER BY id ASC
         LIMIT 1
       )
       RETURNING video_id`,
      [roomId]
    );
    nextVideoId = nextRes.rowCount > 0 ? nextRes.rows[0].video_id : null;
    await client.query(
      "UPDATE rooms SET current_video = $1 WHERE id = $2",
      [nextVideoId, roomId]
    );
    await client.query("COMMIT");
  }catch (err){
    await client.query("ROLLBACK");
    console.error("playNext error:", err);
    return;
  }finally {
    client.release();
  }
if (nextVideoId) {
  resetPlayback(roomId);
  io.to(roomId).emit("play-video", { video: nextVideoId, start: 0 });
  }
  await broadcastState(roomId);

   if (finishedVideoId) {
    try {
      await addToHistory(roomId, finishedVideoId);
      await broadcastHistory(roomId);
    } catch (err) {
      console.error("history error:", err);
    }
  }
}

//getting a title from youtube url
async function youtubeTitleVideo(videoId){
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`;
  try{
    const response = await fetch(oembedUrl)
    // Checks if the video is valid or not
    if(!response.ok) return videoId;
    const data = await response.json();
    return data.title;
  }catch(error){
    return videoId;
  }

}

//recovery functions
const roomDeletionTimers = new Map();

function cancelRoomDeletion(roomID) {
    const timer = roomDeletionTimers.get(roomID);

    if (timer) {
      clearTimeout(timer);
      roomDeletionTimers.delete(roomID);
    }
}

function scheduleRoomDeletion(roomID) {
    if (roomDeletionTimers.has(roomID)) return;
    
    const timer = setTimeout(async () => {
      
      roomDeletionTimers.delete(roomID);
      try {
        const sockets = await io.in(roomID).fetchSockets();

        
        if (sockets.length === 0) {
          await pool.query("DELETE FROM watch_history WHERE room_id = $1", [roomID]);
          await pool.query("DELETE FROM rooms WHERE id = $1",[roomID]);
            // Delete the stored playback state too
          roomPlayback.delete(roomID);
          console.log("Deleted inactive room:", roomID);
        }
      } catch (err) {
        console.error("Room deletion error:", err);
      }}, 60 * 1000);
      
      roomDeletionTimers.set(roomID, timer);
}

// leave room 
async function leaveCurrentRoom(socket, nextRoomID) {
  const oldRoom = socket.data.roomID;
  if (!oldRoom || oldRoom === nextRoomID) return;

  socket.leave(oldRoom);
  socket.data.roomID = null;

  io.to(oldRoom).emit("receive-message", {
    user: "System",
    message: `${socket.data.username || "Guest"} left the room`,
  });

  try {
    const sockets = await io.in(oldRoom).fetchSockets();
    if (sockets.length === 0) scheduleRoomDeletion(oldRoom);
  } catch (err) {
    console.error("leave-room cleanup error:", err);
  }
}
io.on("connection", (socket) => {
  if (socket.recovered && socket.data.roomID) {
    cancelRoomDeletion(socket.data.roomID);
  }

  console.log("socket server on going");
  socket.on("create-room", async (callback) => {
    try {
      let roomID;
      let inserted = false;

      while (!inserted) {
        roomID = generateRoomID();
        const res = await pool.query(
          "INSERT INTO rooms (id, current_video) VALUES ($1, NULL) ON CONFLICT (id) DO NOTHING RETURNING id",
          [roomID]
        );
        if (res.rowCount > 0) inserted = true;
      }
      await leaveCurrentRoom(socket, roomID); 

      socket.join(roomID);
      socket.data.roomID = roomID;
      if (callback) callback({ success: true, roomID });
    } catch (err) {
      console.error("create-room error:", err);
      if (callback) callback({ success: false });
    }
  });

  socket.on("join-room", async (roomName, callback) => {
    // Check the current state of the room. If the queue is not empty play the video
    try {
      const state = await getRoomState(roomName);
      console.log("Room state:", state);
      if (!state) {
        if (callback) callback({ success: false });
        return;
      }
      await leaveCurrentRoom(socket, roomName);
    const existingUsers = await io.in(roomName).fetchSockets();
    socket.join(roomName);
    cancelRoomDeletion(roomName);
    socket.data.roomID = roomName;

    console.log(socket.id + " joined " + roomName);

  if (callback) {
    callback({ success: true });

  }
    const msgRes = await pool.query(
        "SELECT username, body, sent_at FROM messages WHERE room_id = $1 ORDER BY id ASC LIMIT 100",
        [roomName]
      );
    socket.emit("message-history", msgRes.rows);
    socket.emit("queue-updated", { current: state.current, queue: state.queue });
    socket.emit("history-updated", await getRoomHistory(roomName));
    //Recording time stamps + syncing
    if (state.current){

      console.log("Sending video to:", socket.id, state.current);

      socket.emit("play-video", { video: state.current, start: getEstimatedTime(roomName) });

      if(existingUsers.length > 0){
        //gets video timestamp from the user already in the room
        io.to(existingUsers[0].id).emit("get-sync", socket.id);
      }
    }
  } catch(err){
    console.error("join-room error:", err);
    if (callback) callback({ success: false });
  }
  });

  // use exisitng user timestamp to catch new user up to speed
  socket.on("send-sync", (data) =>{
    io.to(data.to).emit("sync-time", {
      video: data.video,
      seconds: data.seconds,
      isPlaying: data.isPlaying
    });
  });

  // pass play/pause straight to everyone else in the room
 socket.on("video-sync", (data) => {
  if (!data || !data.room) return;
  roomPlayback.set(data.room, {
    time: data.time,
    playing: data.action == "play",
    updatedAt: Date.now(),
  });
    socket.to(data.room).emit("video-sync", {
        action: data.action,
        time: data.time
    });
});


socket.on("send-message", async (data) => {
    if (!data || !data.room || !data.message) return;
    const text = String(data.message).trim();
    if (!text) return;

    const username = socket.data.username || "Guest";

    try {
      const inserted = await pool.query(
        `INSERT INTO messages (room_id, username, body)
         VALUES ($1, $2, $3)
         RETURNING username, body, sent_at`,
        [data.room, username, text]
      );
      io.to(data.room).emit("receive-message", inserted.rows[0]);
    } catch (err) {
      console.error("send-message error:", err);
    }
  });

  // Add a video to the end of the queue. data = { room, video }
  socket.on("add-to-queue", async(data) => {
    if (!data || !data.room || !data.video) return;
    const room = await getRoomState(data.room);
    if (!room) return;
    const title = await youtubeTitleVideo(data.video);

    if (!room.current) {
     await pool.query(
          "UPDATE rooms SET current_video = $1 WHERE id = $2",
          [data.video, data.room]
        );
        resetPlayback(data.room);
        io.to(data.room).emit("play-video", { video: data.video, start: 0 });
      } else {
        await pool.query(
          "INSERT INTO queue_items (room_id, video_id, title) VALUES ($1, $2, $3)",
          [data.room, data.video, title]
        );
      }
    await broadcastState(data.room);
  });

  //Enable to the video up//
socket.on("broadcast-video", async(data) =>{
  if(!data || !data.room || !data.video) return;
  const room = await getRoomState(data.room);
  if (!room || room.current) return;
  await pool.query(
        "UPDATE rooms SET current_video = $1 WHERE id = $2",
        [data.video, data.room]
      );
  resetPlayback(data.room);
  io.to(data.room).emit("play-video", { video: data.video, start: 0 });
  await broadcastState(data.room);
})

  // skip to the next video if someone clicked the button
  socket.on("next-video", async(data) => {
    if (!data || !data.room) return;
    const room = await getRoomState(data.room);
    if (!room) return;
    if (data.from && data.from !== room.current) return;
    await playNext(data.room);
  });

socket.on("disconnect", async () => {
    const roomID = socket.data.roomID;
    
    if (!roomID) return;

      socket.to(roomID).emit("receive-message", {
      user: "System",
      message: `${socket.data.username || "Guest"} left the room`,
    });
    
    try {
      const sockets = await io.in(roomID).fetchSockets();
      
      if (sockets.length === 0) {
        scheduleRoomDeletion(roomID);
      }
    }catch (err) {
      console.error("Disconnect cleanup error:", err);
    }
});

});

initDb()
  .then(initHistoryTable)
  .then(() => {
    server.listen(port, hostname, () =>{
      console.log(`http://${hostname}:${port}`);
    })
  })
.catch((err) => {
    console.error("Failed to initialize database:", err);
    process.exit(1);
});
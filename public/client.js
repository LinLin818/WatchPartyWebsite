const socket = io();
const titleNameStorage = {};

let currentRoom = "";
let currentVideo = null;   // YouTube video ID that is playing now
let player = null;         // YouTube player instance
let pendingVideo;          // video to load once the player is ready

let applyingRemoteSync = false;
let pendingSync = null;

let myUsername = " "; //users dont need to see their own in chat
async function loadUsername() {
    try {
        const res = await fetch("/api/username");
        const data = await res.json();
        myUsername = data.username;
        showUsername(data.username);
    } catch (e) {
        showUsername("Guest");
    }
}

function showUsername(name) {
    const el = document.getElementById("username");
    if (el) el.textContent = name;
}

const newNameBtn = document.getElementById("new-name");
if (newNameBtn) {
    newNameBtn.onclick = async () => {
        const res = await fetch("/api/username/regenerate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ socketId: socket.id }),
        });
        const data = await res.json();
        myUsername = data.username;
        showUsername(data.username);
    };
}


//allowing users pick their own name

const nameForm = document.getElementById("name-form");
if (nameForm) {
    nameForm.onsubmit = async (e) => {
        e.preventDefault(); 
        const input = document.getElementById("name-input");
        const errorEl = document.getElementById("name-error");  
        const wanted = input.value.trim();
        errorEl.textContent = "";
        if (!wanted) return;
        try{
        const res = await fetch("/api/username/set", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: wanted, socketId: socket.id }),
        });
        const data = await res.json();
        if (!res.ok) {
            errorEl.textContent = data.error || "Could not set name";
            return;
        }
        myUsername = data.username;
        showUsername(data.username);
        input.value = "";
    }catch (err){
        errorEL.textContent = "try again";
    }
       
        }
    };
const usernameReady = loadUsername();

// ---------- Helpers ----------
function extractVideoId(input) {
    input = input.trim();

    try {
        const url = new URL(input);

        if (input.includes("v=")) {
        return input.split("v=")[1].split("&")[0];
    }

    if (input.includes("youtu.be/")) {
        return input.split("youtu.be/")[1].split("?")[0];
    }
    } catch (e) {
        // Not a URL
    }

    if (input.length === 11) {
        return input;
    }

    return null;
}
let pendingStart = 0;

function loadVideo(id, startSeconds = 0) {
    currentVideo = id;

    if (!playerReady || !player) {
        pendingVideo = id;
        pendingStart = startSeconds;
        return;
    }

    pendingVideo = undefined;

    if (id) {
        applyingRemoteSync = true;
        player.loadVideoById({videoId: id, startSeconds});
        setTimeout(() => {applyingRemoteSync = false;}, 1000);
    } else {
        player.stopVideo();
    }
}
// fetching video name
async function fetchVideoTitle(id){
    if(!id)return '';
    if(titleNameStorage[id]) return titleNameStorage[id];
    try{
       const videoUrl = `https://www.youtube.com/watch?v=${id}`;
        const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`;
        const res = await fetch(url);
        const data = await res.json();
        titleNameStorage[id] = data.title;
        return data.title;

    }catch(e){
        return id;  // Fallback to video ID if fetch fails
    }
}
// ---------- YouTube player ----------
let playerReady = false;

function initializeYouTubePlayer() {
    if (player) return;

    console.log("DEBUG: Initializing YouTube player");

    player = new YT.Player("player", {
        height: "100%",
        width: "600",

        playerVars: {
            autoplay: 1
        },

        events: {
            onReady: () => {
                console.log("DEBUG: YouTube player ready");

                playerReady = true;

                if (pendingVideo !== undefined) {
                    loadVideo(pendingVideo, pendingStart);
                }
            },

            onStateChange: (e) => {
                if (applyingRemoteSync) return;
                if (!currentRoom || !currentVideo) return;

                // Video ended
                if (e.data === YT.PlayerState.ENDED) {
                    socket.emit("next-video", {
                        room: currentRoom,
                        from: currentVideo
                    });
                    return;
                }

                // Video playing
                if (e.data === YT.PlayerState.PLAYING) {
                    socket.emit("video-sync", {
                        room: currentRoom,
                        action: "play",
                        time: player.getCurrentTime()
                    });

                    const title = player.getVideoData?.()?.title;

                    if (title) {
                        titleNameStorage[currentVideo] = title;

                        document.getElementById("now-playing").textContent =
                            "Now playing: " + title;
                    }
                }

                // Video paused
                if (e.data === YT.PlayerState.PAUSED) {
                    socket.emit("video-sync", {
                        room: currentRoom,
                        action: "pause",
                        time: player.getCurrentTime()
                    });
                }
            }
        }
    });
}

// YouTube API calls this when it finishes loading
window.onYouTubeIframeAPIReady = initializeYouTubePlayer;

// If the API already loaded before this script,
// initialize the player immediately.
if (window.YT && window.YT.Player) {
    initializeYouTubePlayer();
}

// ---------- Rooms & chat ----------

//unlock chat
function enableRoom() {
    const messageBox = document.getElementById("message");

    messageBox.disabled = false;
    messageBox.placeholder = "Enter message";

    document.getElementById("send").disabled = false;
}

// Create a new room
document.getElementById("create-room").onclick = () => {
    socket.emit("create-room", (response) => {

                if (!response || !response.success) {
            alert("Could not create room");
            return;
        }
        
        if (currentRoom) resetRoomUI();
        currentRoom = response.roomID;

        // Update the URL
        history.pushState({}, "", `/room/${currentRoom}`);

        document.getElementById("room-info").textContent = "Room ID: " + currentRoom;
        enableRoom();

        console.log("Created room:", currentRoom);
    });
};

// Join an existing room using a room ID
document.getElementById("join-room").onclick = () => {
    const roomID = document.getElementById("room-id").value.trim();
    
    if (!roomID) {
        return alert("Please enter a room ID");
    }
    
    socket.emit("join-room", roomID, (response) => {
              if (!response || !response.success) {
            return alert("Room does not exist!");
        }

        if (currentRoom && currentRoom !== roomID) resetRoomUI();
        currentRoom = roomID;

        // Update URL
        history.pushState({}, "", `/room/${currentRoom}`);

        document.getElementById("room-info").textContent = "Room ID: " + currentRoom;
         enableRoom();
        console.log("Successfully joined room:", currentRoom);
    });
};


    // Automatically join room if URL contains a room ID


// Get room ID from the current URL
function getRoomFromURL() {
    const parts = window.location.pathname.split("/");
    return parts[1] === "room" ? parts[2] : null;
}

// Restore room when navigating
function restoreRoomFromURL() {
    const roomID = getRoomFromURL();
    
    if (!roomID || !socket.connected) return;

    socket.emit("join-room", roomID, (response) => {
        if (!response || !response.success) {
            console.error("Could not restore room:", roomID);
            return;
        }
        currentRoom = roomID;
        document.getElementById("room-info").textContent = "Room ID: " + currentRoom;
        enableRoom();
        console.log("Restored room:", currentRoom);
    });
}

// Handle browser back and forward buttons
window.addEventListener("popstate", () => {
    restoreRoomFromURL();
});

// Handle page restoration from browser cache
window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
        if (socket.connected) {
            restoreRoomFromURL();
        } else {
            socket.connect();
        }
    }
});

socket.on("connect", () => {
    restoreRoomFromURL();
});

// Chat: send a text message to everyone in the room
document.getElementById("send").onclick = () => {
    const box = document.getElementById("message");
    if (!currentRoom || !box.value) return;
    socket.emit("send-message", { room: currentRoom, message: box.value });
    box.value = "";
};

function showMessage(payload){
    const li = document.createElement("li");
    const bubble = document.createElement("div");
    bubble.className = "bubble"; 

    if (payload.username == myUsername){
        li.className = "mine"; //dont see own username
        bubble.textContent = payload.body; 
    } else if (payload.username){
        li.className = "other";

        const name = document.createElement("div");
        name.className = "chat-name";
        name.textContent = payload.username;
        li.appendChild(name);

        bubble.textContent = payload.body; 
    } else {
        li.className = "system";
        bubble.textContent = payload.message; //system message when leaves room
    }
    li.appendChild(bubble);
    document.getElementById("messages").appendChild(li);
}

socket.on("receive-message", showMessage);

socket.on("message-history", async (messages) => {
    await usernameReady;
    document.getElementById("messages").innerHTML = "";
    messages.forEach(showMessage);
});

// ---------- Queue ----------
document.getElementById("add-video").onclick = () => {
    const input = document.getElementById("video-url");
    const id = extractVideoId(input.value);
    if (!currentRoom) return alert("Join a room first");
    if (!id) return alert("Enter a valid YouTube link");
    socket.emit("add-to-queue", { room: currentRoom, video: id });
    input.value = "";
};

// Play the pasted video right now for everyone in the room
document.getElementById("play-now").onclick = () => {
    const input = document.getElementById("video-url");
    const id = extractVideoId(input.value);
    if (!currentRoom) return alert("Join a room first");
    if (!id) return alert("Enter a valid YouTube link");
    socket.emit("broadcast-video", { room: currentRoom, video: id });
    input.value = "";
};

document.getElementById("skip").onclick = () => {
    if (!currentRoom) return;
    socket.emit("next-video", { room: currentRoom });
};

socket.on("play-video", ({ video, start }) => {
    console.log("DEBUG: Received video:", video, "at", start);
    loadVideo(video, start || 0);
});


socket.on("video-sync", ({ action, time }) => {
    if (!player || !player.seekTo) return;

    applyingRemoteSync = true;

    // Sync timestamp
    if (typeof time === "number") {
        const localTime = player.getCurrentTime();

        if (Math.abs(localTime - time) > 0.5) {
            player.seekTo(time, true);
        }
    }

    // Sync play/pause
    if (action === "play") {
        player.playVideo();
    }

    if (action === "pause") {
        player.pauseVideo();
    }

    setTimeout(() => {
        applyingRemoteSync = false;
    }, 500);
});

socket.on("queue-updated", ({ current, queue }) => {

    const list = document.getElementById("queue");
    list.innerHTML = "";
    queue.forEach((video) => {
        const li = document.createElement("li");
        li.textContent = typeof video === "string"
            ? video
            : video.title;

        list.appendChild(li);
    });
});

// clear the old room's video, queue, history and chat when switching rooms
function resetRoomUI() {
    loadVideo(null); // stops the old room's video
    document.getElementById("now-playing").textContent = "Nothing playing";
    document.getElementById("queue").innerHTML = "";
    document.getElementById("history").innerHTML =
        '<li class="history-empty">Nothing watched yet</li>';
    document.getElementById("messages").innerHTML = "";
}

socket.on("history-updated", (history) => {
    const list = document.getElementById("history");
    if (!list) return;
    list.innerHTML = "";

    if (!history || history.length === 0) {
        const li = document.createElement("li");
        li.className = "history-empty";
        li.textContent = "Nothing watched yet";
        list.appendChild(li);
        return;
    }

    history.forEach((video) => {
        const li = document.createElement("li");
        li.className = "history-item";

        const title = document.createElement("span");
        title.textContent = video.title;
        if (video.watchedAt) {
            title.title = "Watched " + new Date(video.watchedAt).toLocaleString();
        }

        const replay = document.createElement("button");
        replay.textContent = "Add to Queue";
        replay.onclick = () => {
            if (!currentRoom) return;
            socket.emit("add-to-queue", { room: currentRoom, video: video.id });
        };

        li.appendChild(title);
        li.appendChild(replay);
        list.appendChild(li);
    });
});

// Existing user sends their current state to the new user
socket.on("get-sync", (newUserId) => {
    if (!player || !currentVideo) return;

    socket.emit("send-sync", {
        to: newUserId,
        video: currentVideo,
        seconds: player.getCurrentTime(),
        isPlaying: player.getPlayerState() === YT.PlayerState.PLAYING
    });
});

// New user receives the existing user's state
socket.on("sync-time", ({ video, seconds, isPlaying }) => {
    if (!player) return;

    currentVideo = video;
    applyingRemoteSync = true;

    player.loadVideoById({
        videoId: video,
        startSeconds: seconds
    });

    if (!isPlaying) {
        setTimeout(() => {
            player.pauseVideo();
            applyingRemoteSync = false;
        }, 500);
    } else {
        setTimeout(() => {
            applyingRemoteSync = false;
        }, 500);
    }
});
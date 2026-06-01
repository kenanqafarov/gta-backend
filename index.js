import express from "express";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, "../client");
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "0.0.0.0";
const clients = new Map();

// Global synchronized state managed by the designated "host" client
let globalNpcs = [];
let globalVehicles = [];
let globalGameTime = 0;
let globalIsRaining = false;

// Initialize Express app
const app = express();

// Serve health status
app.get("/health", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ok: true,
    clients: clients.size,
    hostId: getHostId(),
    npcs: globalNpcs.length,
    vehicles: globalVehicles.length,
    players: [...clients.entries()].map(([id, client]) => ({
      id,
      color: client.color,
      nickname: client.state?.nickname ?? null,
      hasState: Boolean(client.state),
      x: client.state?.x ?? null,
      y: client.state?.y ?? null,
    })),
  });
});

// Serve static client assets
app.use(express.static(clientDir));

// Helper for sending structured JSON WebSocket messages
function send(ws, message) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

// Helper for broadcasting messages to everyone else
function broadcast(message, exceptId = null) {
  const packet = JSON.stringify(message);
  for (const [id, client] of clients) {
    if (id === exceptId || client.ws.readyState !== client.ws.OPEN) continue;
    client.ws.send(packet);
  }
}

// Retrieve client snapshot mapping IDs, colors, and game states
function playerSnapshot() {
  return [...clients.entries()].map(([id, client]) => ({
    id,
    color: client.color,
    state: client.state,
  }));
}

// Return the oldest active client as the designated simulation host
function getHostId() {
  return clients.keys().next().value || null;
}

// Wrap express app inside http server for ws integration
const server = createServer(app);
const wss = new WebSocketServer({ server });

wss.on("connection", (ws) => {
  const id = randomUUID();
  const color = `hsl(${Math.floor(Math.random() * 360)} 78% 62%)`;
  const spawn = { x: 500 + clients.size * 34, y: 245 + clients.size * 20 };
  
  // Set initial player record
  clients.set(id, {
    ws,
    color,
    joinedAt: Date.now(),
    state: {
      id,
      nickname: "Guest",
      x: spawn.x,
      y: spawn.y,
      dir: 0,
      weapon: null,
      hp: 200,
      state: "idle",
      score: 0,
      wanted: 0,
      attackTimer: 0,
      vehicle: null,
      color,
      serverTime: Date.now(),
    },
  });

  // Welcome the newcomer
  send(ws, {
    type: "welcome",
    id,
    color,
    spawn,
    hostId: getHostId(),
    players: playerSnapshot(),
  });
  
  // Broadcast joining event
  broadcast({ type: "playerJoined", id, color }, id);
  broadcast({ type: "serverStats", count: clients.size });

  ws.on("message", (raw) => {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }

    const client = clients.get(id);
    if (!client) return;

    // Handle client coordinate and details broadcast
    if (message.type === "state") {
      client.state = { ...message.state, id, color, serverTime: Date.now() };
      
      // If this client is the designated host, sync their NPC/Vehicle calculations globally
      if (id === getHostId()) {
        if (message.npcs) globalNpcs = message.npcs;
        if (message.vehicles) globalVehicles = message.vehicles;
        if (message.gameTime !== undefined) globalGameTime = message.gameTime;
        if (message.isRaining !== undefined) globalIsRaining = message.isRaining;
      }
      return;
    }

    // Handle shooting broadcast
    if (message.type === "shot") {
      broadcast({ type: "shot", id, shot: message.shot }, id);
      return;
    }

    // Handle standard game events (death, respawns)
    if (message.type === "event") {
      broadcast({ type: "event", id, event: message.event }, id);
    }
  });

  ws.on("close", () => {
    clients.delete(id);
    broadcast({ type: "playerLeft", id });
    broadcast({ type: "serverStats", count: clients.size });
    
    // Reset global state if no clients remain
    if (clients.size === 0) {
      globalNpcs = [];
      globalVehicles = [];
      globalGameTime = 0;
      globalIsRaining = false;
    }
  });
});

// Periodic state syncing (every 50ms)
setInterval(() => {
  if (clients.size === 0) return;
  broadcast({
    type: "snapshot",
    count: clients.size,
    hostId: getHostId(),
    players: playerSnapshot(),
    npcs: globalNpcs,
    vehicles: globalVehicles,
    gameTime: globalGameTime,
    isRaining: globalIsRaining,
    serverTime: Date.now(),
  });
}, 50);

server.listen(port, host, () => {
  console.log(`Pixel Crime City multiplayer running at http://localhost:${port}`);
  console.log(`LAN players should open http://<your-ip>:3000`);
});

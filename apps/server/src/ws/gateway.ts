import { WebSocket, WebSocketServer } from "ws";
import { IncomingMessage } from "http";
import { pool } from "../db/pool.js";

type SocketWithUser = WebSocket & {
  userId?: string;
  isAlive?: boolean;
};

// userId -> conjunto de sockets ativos (permite múltiplas abas/dispositivos)
const userSockets = new Map<string, Set<SocketWithUser>>();

function addUserSocket(userId: string, ws: SocketWithUser) {
  let set = userSockets.get(userId);
  if (!set) {
    set = new Set();
    userSockets.set(userId, set);
  }
  set.add(ws);
}

function removeUserSocket(userId: string, ws: SocketWithUser) {
  const set = userSockets.get(userId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) {
    userSockets.delete(userId);
  }
}

export function sendToUser(userId: string, payload: unknown) {
  const set = userSockets.get(userId);
  if (!set || set.size === 0) return;

  const data = JSON.stringify(payload);
  for (const socket of set) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(data);
    }
  }
}

export function broadcastToUsers(userIds: string[], payload: unknown) {
  const uniqueIds = Array.from(new Set(userIds));
  for (const uid of uniqueIds) {
    sendToUser(uid, payload);
  }
}

export async function broadcastToChannelMembers(channelId: string, payload: unknown) {
  const res = await pool.query(
    `SELECT DISTINCT sm.user_id
     FROM channels c
     JOIN server_members sm ON sm.server_id = c.server_id
     WHERE c.id = $1`,
    [channelId]
  );
  const memberIds = res.rows.map((r: { user_id: string }) => r.user_id);
  broadcastToUsers(memberIds, payload);
}

export function broadcastChannelMessageUpdated(
  channelId: string,
  message: { id: string; content: string; edited_at: string | Date }
) {
  void broadcastToChannelMembers(channelId, {
    type: "channel:message:updated",
    channelId,
    message: {
      id: message.id,
      content: message.content,
      edited_at:
        message.edited_at instanceof Date
          ? message.edited_at.toISOString()
          : message.edited_at,
    },
  });
}

export function broadcastChannelMessageDeleted(channelId: string, messageId: string) {
  void broadcastToChannelMembers(channelId, {
    type: "channel:message:deleted",
    channelId,
    messageId,
  });
}

export function broadcastDmMessageUpdated(
  participantIds: string[],
  dmId: string,
  message: { id: string; content: string; edited_at: string | Date }
) {
  broadcastToUsers(participantIds, {
    type: "dm:message:updated",
    dmId,
    message: {
      id: message.id,
      content: message.content,
      edited_at:
        message.edited_at instanceof Date
          ? message.edited_at.toISOString()
          : message.edited_at,
    },
  });
}

export function broadcastDmMessageDeleted(
  participantIds: string[],
  dmId: string,
  messageId: string
) {
  broadcastToUsers(participantIds, {
    type: "dm:message:deleted",
    dmId,
    messageId,
  });
}

async function getRelatedUserIdsForPresence(userId: string): Promise<string[]> {
  const res = await pool.query(
    `SELECT DISTINCT other_id
     FROM (
       SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS other_id
       FROM friendships
       WHERE (user_a = $1 OR user_b = $1) AND status = 'accepted'
       UNION
       SELECT sm2.user_id AS other_id
       FROM server_members sm1
       JOIN server_members sm2 ON sm2.server_id = sm1.server_id
       WHERE sm1.user_id = $1 AND sm2.user_id <> $1
     ) sub
     WHERE other_id IS NOT NULL`,
    [userId]
  );

  return res.rows.map((r: { other_id: string }) => r.other_id);
}

export async function broadcastPresence(userId: string, status: "online" | "offline") {
  await pool.query(`UPDATE users SET status = $1 WHERE id = $2`, [status, userId]);
  const targets = await getRelatedUserIdsForPresence(userId);
  broadcastToUsers(targets, {
    type: "presence:update",
    userId,
    status,
  });
}

export function setupWebSocketGateway(
  server: any,
  verifyToken: (token: string) => { sub: string } | null
) {
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", async (ws: SocketWithUser, req: IncomingMessage) => {
    const url = new URL(req.url || "", `http://${req.headers.host || "localhost"}`);
    const token = url.searchParams.get("token") || "";
    const payload = verifyToken(token);

    if (!payload?.sub) {
      ws.close(4001, "Unauthorized");
      return;
    }

    const userId = payload.sub;
    ws.userId = userId;
    ws.isAlive = true;

    const wasOffline = !userSockets.has(userId) || userSockets.get(userId)!.size === 0;
    addUserSocket(userId, ws);

    if (wasOffline) {
      await broadcastPresence(userId, "online");
    }

    ws.on("pong", () => {
      ws.isAlive = true;
    });

    ws.on("message", async (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg?.type === "ping") {
          ws.send(JSON.stringify({ type: "pong" }));
        }
      } catch {
        // Ignora mensagens malformadas
      }
    });

    ws.on("close", async () => {
      removeUserSocket(userId, ws);
      const stillOnline = userSockets.has(userId) && userSockets.get(userId)!.size > 0;
      if (!stillOnline) {
        await broadcastPresence(userId, "offline");
      }
    });
  });

  const interval = setInterval(() => {
    for (const client of wss.clients) {
      const sock = client as SocketWithUser;
      if (sock.isAlive === false) {
        sock.terminate();
        continue;
      }
      sock.isAlive = false;
      sock.ping();
    }
  }, 30000);

  wss.on("close", () => {
    clearInterval(interval);
  });

  return wss;
}
// Mantém compatibilidade caso o server.ts chame registerWsGateway(app, ...) ou registerWsGateway(server, verifyToken)
export async function registerWsGateway(
  appOrServer: any,
  verifyToken?: (token: string) => { sub: string } | null
) {
  const defaultVerifyToken = (token: string) => {
    try {
      if (typeof appOrServer?.jwt?.verify === "function") {
        return appOrServer.jwt.verify(token) as { sub: string };
      }
      return null;
    } catch {
      return null;
    }
  };

  const httpServer = appOrServer?.server ?? appOrServer;
  const verifier = verifyToken ?? defaultVerifyToken;

  return setupWebSocketGateway(httpServer, verifier);
}
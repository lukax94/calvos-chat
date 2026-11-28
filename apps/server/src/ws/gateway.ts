import { FastifyInstance } from "fastify";
import { WebSocket } from "ws";
import { pool } from "../db/pool.js";

const socketsByUser = new Map<string, Set<WebSocket>>();

function registerSocket(userId: string, socket: WebSocket) {
  let set = socketsByUser.get(userId);
  if (!set) {
    set = new Set();
    socketsByUser.set(userId, set);
  }
  set.add(socket);
}

function unregisterSocket(userId: string, socket: WebSocket) {
  const set = socketsByUser.get(userId);
  if (!set) return;
  set.delete(socket);
  if (set.size === 0) {
    socketsByUser.delete(userId);
  }
}

export function sendToUser(userId: string, payload: unknown) {
  const set = socketsByUser.get(userId);
  if (!set) return;
  const raw = JSON.stringify(payload);
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(raw);
    }
  }
}

export async function getPresenceRecipientIds(userId: string): Promise<string[]> {
  const res = await pool.query(
    `SELECT DISTINCT recipient_id
     FROM (
       SELECT CASE
                WHEN requester_id = $1 THEN addressee_id
                ELSE requester_id
              END AS recipient_id
       FROM friendships
       WHERE status = 'accepted'
         AND (requester_id = $1 OR addressee_id = $1)

       UNION

       SELECT sm2.user_id AS recipient_id
       FROM server_members sm1
       JOIN server_members sm2 ON sm2.server_id = sm1.server_id
       WHERE sm1.user_id = $1 AND sm2.user_id <> $1
     ) recipients`,
    [userId]
  );
  return res.rows.map((r) => r.recipient_id as string);
}

export async function broadcastPresence(userId: string, status: "online" | "offline") {
  const recipientIds = await getPresenceRecipientIds(userId);
  for (const recipientId of recipientIds) {
    sendToUser(recipientId, {
      type: "presence:update",
      data: { userId, status },
    });
  }
}

export async function registerWsGateway(app: FastifyInstance) {
  app.get("/ws", { websocket: true }, async (socket, request) => {
    const query = request.query as { token?: string };
    if (!query?.token) {
      socket.close(4001, "Token ausente");
      return;
    }

    let userId: string;
    try {
      const decoded = app.jwt.verify<{ sub: string }>(query.token);
      userId = decoded.sub;
    } catch {
      socket.close(4002, "Token inválido");
      return;
    }

    const wasOffline = !socketsByUser.has(userId);
    registerSocket(userId, socket);

    if (wasOffline) {
      await pool
        .query(`UPDATE users SET status = 'online', updated_at = NOW() WHERE id = $1`, [userId])
        .catch(() => {});
      await broadcastPresence(userId, "online").catch(() => {});
    }

    sendToUser(userId, { type: "ready", data: { userId, app: "Calvo's Chat" } });

    socket.on("message", async (rawData) => {
      try {
        const event = JSON.parse(rawData.toString());

        if (event?.type === "dm:send") {
          const dmChannelId = String(event.dmChannelId || "");
          const content = String(event.content || "").trim();

          if (!dmChannelId || !content) {
            socket.send(
              JSON.stringify({ type: "error", error: "dmChannelId e content são obrigatórios." })
            );
            return;
          }

          const participantsRes = await pool.query(
            `SELECT user_id FROM dm_participants WHERE dm_channel_id = $1`,
            [dmChannelId]
          );
          const participantIds = participantsRes.rows.map((r) => r.user_id as string);

          if (!participantIds.includes(userId)) {
            socket.send(
              JSON.stringify({ type: "error", error: "Você não participa desta DM." })
            );
            return;
          }

          const inserted = await pool.query(
            `INSERT INTO messages (dm_channel_id, author_id, content)
             VALUES ($1, $2, $3)
             RETURNING id, dm_channel_id, author_id, content, edited_at, created_at`,
            [dmChannelId, userId, content]
          );

          const message = inserted.rows[0];

          for (const pid of participantIds) {
            sendToUser(pid, { type: "dm:new", data: message });
          }
        } else if (event?.type === "channel:send") {
          const channelId = String(event.channelId || "");
          const content = String(event.content || "").trim();

          if (!channelId || !content) {
            socket.send(
              JSON.stringify({ type: "error", error: "channelId e content são obrigatórios." })
            );
            return;
          }

          const accessRes = await pool.query(
            `SELECT c.server_id
             FROM channels c
             JOIN server_members sm ON sm.server_id = c.server_id
             WHERE c.id = $1 AND sm.user_id = $2`,
            [channelId, userId]
          );

          const serverId = accessRes.rows[0]?.server_id as string | undefined;
          if (!serverId) {
            socket.send(
              JSON.stringify({ type: "error", error: "Sem acesso a este canal." })
            );
            return;
          }

          const inserted = await pool.query(
            `INSERT INTO channel_messages (channel_id, author_id, content)
             VALUES ($1, $2, $3)
             RETURNING id, channel_id, author_id, content, edited_at, created_at`,
            [channelId, userId, content]
          );

          const authorRes = await pool.query(
            `SELECT username, display_name FROM users WHERE id = $1`,
            [userId]
          );
          const author = authorRes.rows[0];

          const payloadMessage = {
            ...inserted.rows[0],
            author_username: author?.username || "usuario",
            author_display_name: author?.display_name || "Usuário",
          };

          const membersRes = await pool.query(
            `SELECT user_id FROM server_members WHERE server_id = $1`,
            [serverId]
          );

          for (const m of membersRes.rows) {
            sendToUser(m.user_id as string, {
              type: "channel:new",
              data: { serverId, message: payloadMessage },
            });
          }
        }
      } catch {
        socket.send(JSON.stringify({ type: "error", error: "Payload JSON inválido." }));
      }
    });

    socket.on("close", async () => {
      unregisterSocket(userId, socket);
      if (!socketsByUser.has(userId)) {
        await pool
          .query(`UPDATE users SET status = 'offline', updated_at = NOW() WHERE id = $1`, [userId])
          .catch(() => {});
        await broadcastPresence(userId, "offline").catch(() => {});
      }
    });
  });
}
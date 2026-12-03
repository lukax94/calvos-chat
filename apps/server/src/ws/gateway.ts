import { FastifyInstance } from "fastify";
import { WebSocket } from "ws";
import { pool } from "../db/pool.js";

type SocketWithUser = WebSocket & {
  userId?: string;
  isAlive?: boolean;
};

type CallScope = "dm" | "voice";

interface VoiceMuteState {
  micMuted: boolean;
  audioMuted: boolean;
}

// userId -> conjunto de sockets ativos (permite múltiplas abas/dispositivos)
const userSockets = new Map<string, Set<SocketWithUser>>();

// voiceChannelId -> Set de userIds conectados no canal de voz
const voiceRooms = new Map<string, Set<string>>();

// voiceChannelId -> (userId -> estado de mute de mic e saída de áudio)
const voiceStatesByChannel = new Map<string, Map<string, VoiceMuteState>>();

// userId -> voiceChannelId atual (facilita desconexão limpa ao fechar socket)
const userVoiceChannel = new Map<string, string>();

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
       SELECT CASE
                WHEN requester_id = $1 THEN addressee_id
                ELSE requester_id
              END AS other_id
       FROM friendships
       WHERE (requester_id = $1 OR addressee_id = $1) AND status = 'accepted'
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
  try {
    await pool.query(`UPDATE users SET status = $1 WHERE id = $2`, [status, userId]);
    const targets = await getRelatedUserIdsForPresence(userId);
    broadcastToUsers(targets, {
      type: "presence:update",
      userId,
      status,
    });
  } catch (err) {
    console.error("[WS] Falha ao atualizar/divulgar presença:", err);
  }
}

async function getDmParticipantIds(dmChannelId: string): Promise<string[]> {
  const res = await pool.query(
    `SELECT user_id FROM dm_participants WHERE dm_channel_id = $1`,
    [dmChannelId]
  );
  return res.rows.map((r: { user_id: string }) => r.user_id);
}

async function isChannelMember(channelId: string, userId: string): Promise<boolean> {
  const res = await pool.query(
    `SELECT 1
     FROM channels c
     JOIN server_members sm ON sm.server_id = c.server_id
     WHERE c.id = $1 AND sm.user_id = $2`,
    [channelId, userId]
  );
  return (res.rowCount ?? 0) > 0;
}

async function getServerMemberRole(channelId: string, userId: string): Promise<string | null> {
  const res = await pool.query(
    `SELECT sm.role
     FROM channels c
     JOIN server_members sm ON sm.server_id = c.server_id
     WHERE c.id = $1 AND sm.user_id = $2`,
    [channelId, userId]
  );
  return (res.rows[0]?.role as string | undefined) ?? null;
}

function canMoveInVoice(role: string | null): boolean {
  return role === "owner" || role === "admin" || role === "moderator";
}

function canKickFromVoice(role: string | null): boolean {
  return role === "owner" || role === "admin";
}

function setChannelVoiceMuteState(
  channelId: string,
  userId: string,
  state: VoiceMuteState | null
) {
  if (!state) {
    const roomStates = voiceStatesByChannel.get(channelId);
    if (roomStates) {
      roomStates.delete(userId);
      if (roomStates.size === 0) {
        voiceStatesByChannel.delete(channelId);
      }
    }
    return;
  }

  let roomStates = voiceStatesByChannel.get(channelId);
  if (!roomStates) {
    roomStates = new Map();
    voiceStatesByChannel.set(channelId, roomStates);
  }
  roomStates.set(userId, state);
}

function sendVoiceRoomStatesToUser(userId: string, channelId: string) {
  const roomStates = voiceStatesByChannel.get(channelId);
  if (!roomStates) return;

  for (const [peerId, state] of roomStates.entries()) {
    if (peerId !== userId) {
      sendToUser(userId, {
        type: "voice:state",
        data: {
          channelId,
          userId: peerId,
          micMuted: state.micMuted,
          audioMuted: state.audioMuted,
        },
      });
    }
  }
}

function broadcastVoiceStateToRoom(
  channelId: string,
  targetUserId: string,
  state: VoiceMuteState,
  excludeUserId?: string
) {
  const room = voiceRooms.get(channelId);
  if (!room) return;

  for (const peerId of room) {
    if (excludeUserId && peerId === excludeUserId) continue;
    sendToUser(peerId, {
      type: "voice:state",
      data: {
        channelId,
        userId: targetUserId,
        micMuted: state.micMuted,
        audioMuted: state.audioMuted,
      },
    });
  }
}

async function handleVoiceState(senderId: string, msg: any) {
  const channelId = String(msg?.channelId || userVoiceChannel.get(senderId) || "").trim();
  if (!channelId) return;

  const room = voiceRooms.get(channelId);
  if (!room || !room.has(senderId)) return;

  const nextState: VoiceMuteState = {
    micMuted: Boolean(msg?.micMuted),
    audioMuted: Boolean(msg?.audioMuted),
  };

  setChannelVoiceMuteState(channelId, senderId, nextState);
  broadcastVoiceStateToRoom(channelId, senderId, nextState, senderId);
}

function broadcastVoiceParticipants(channelId: string) {
  const room = voiceRooms.get(channelId);
  const userIds = room ? Array.from(room) : [];
  void broadcastToChannelMembers(channelId, {
    type: "voice:participants",
    data: { channelId, userIds },
  });
}

async function sendVoiceSnapshotToUser(userId: string) {
  for (const [channelId, room] of voiceRooms.entries()) {
    if (room.size > 0 && (await isChannelMember(channelId, userId))) {
      sendToUser(userId, {
        type: "voice:participants",
        data: { channelId, userIds: Array.from(room) },
      });
      sendVoiceRoomStatesToUser(userId, channelId);
    }
  }
}

async function joinVoiceRoom(userId: string, channelId: string, ws: SocketWithUser) {
  const allowed = await isChannelMember(channelId, userId);
  if (!allowed) {
    ws.send(JSON.stringify({ type: "error", error: "Acesso negado a este canal de voz." }));
    return;
  }

  const prevChannelId = userVoiceChannel.get(userId);
  if (prevChannelId && prevChannelId !== channelId) {
    leaveVoiceRoom(userId, prevChannelId);
  }

  let room = voiceRooms.get(channelId);
  if (!room) {
    room = new Set();
    voiceRooms.set(channelId, room);
  }
  room.add(userId);
  userVoiceChannel.set(userId, channelId);

  if (!voiceStatesByChannel.get(channelId)?.has(userId)) {
    setChannelVoiceMuteState(channelId, userId, { micMuted: false, audioMuted: false });
  }

  broadcastVoiceParticipants(channelId);
  sendVoiceRoomStatesToUser(userId, channelId);

  // Notifica os outros peers já na sala para negociarem conexão
  for (const peerId of room) {
    if (peerId !== userId) {
      sendToUser(peerId, {
        type: "call:accepted",
        data: {
          scope: "voice",
          targetId: channelId,
          fromUserId: userId,
        },
      });
    }
  }
}

function leaveVoiceRoom(userId: string, channelId?: string) {
  const targetChannelId = channelId || userVoiceChannel.get(userId);
  if (!targetChannelId) return;

  setChannelVoiceMuteState(targetChannelId, userId, null);
  broadcastVoiceStateToRoom(
    targetChannelId,
    userId,
    { micMuted: false, audioMuted: false },
    userId
  );

  const room = voiceRooms.get(targetChannelId);
  if (room) {
    room.delete(userId);
    if (room.size === 0) {
      voiceRooms.delete(targetChannelId);
    } else {
      for (const peerId of room) {
        sendToUser(peerId, {
          type: "call:ended",
          data: {
            scope: "voice",
            targetId: targetChannelId,
            fromUserId: userId,
          },
        });
      }
    }
  }

  if (userVoiceChannel.get(userId) === targetChannelId) {
    userVoiceChannel.delete(userId);
  }

  broadcastVoiceParticipants(targetChannelId);
}

async function handleVoiceMove(senderId: string, msg: any, ws: SocketWithUser) {
  const targetUserId = String(msg?.targetUserId || "").trim();
  const fromChannelId = String(msg?.fromChannelId || userVoiceChannel.get(targetUserId) || "").trim();
  const toChannelId = String(msg?.toChannelId || "").trim();

  if (!targetUserId || !fromChannelId || !toChannelId || fromChannelId === toChannelId) {
    return;
  }

  const senderRole = await getServerMemberRole(fromChannelId, senderId);
  if (!canMoveInVoice(senderRole)) {
    ws.send(
      JSON.stringify({ type: "error", error: "Sem permissão para mover usuários na voz." })
    );
    return;
  }

  const destAllowed = await isChannelMember(toChannelId, targetUserId);
  if (!destAllowed) {
    ws.send(
      JSON.stringify({
        type: "error",
        error: "Usuário não pertence ao servidor do canal destino.",
      })
    );
    return;
  }

  const room = voiceRooms.get(fromChannelId);
  if (!room || !room.has(targetUserId)) return;

  leaveVoiceRoom(targetUserId, fromChannelId);
  await joinVoiceRoom(targetUserId, toChannelId, ws);

  sendToUser(targetUserId, {
    type: "voice:moved",
    data: {
      fromChannelId,
      toChannelId,
      movedByUserId: senderId,
    },
  });
}

async function handleVoiceKick(senderId: string, msg: any, ws: SocketWithUser) {
  const targetUserId = String(msg?.targetUserId || "").trim();
  const channelId = String(msg?.channelId || userVoiceChannel.get(targetUserId) || "").trim();

  if (!targetUserId || !channelId) return;

  const senderRole = await getServerMemberRole(channelId, senderId);
  if (!canKickFromVoice(senderRole)) {
    ws.send(
      JSON.stringify({
        type: "error",
        error: "Apenas admin ou dono podem remover do canal de voz.",
      })
    );
    return;
  }

  leaveVoiceRoom(targetUserId, channelId);

  sendToUser(targetUserId, {
    type: "voice:kicked",
    data: {
      channelId,
      kickedByUserId: senderId,
    },
  });
}

async function handleDmSend(senderId: string, rawMsg: any, ws: SocketWithUser) {
  const dmChannelId = String(rawMsg?.dmChannelId || rawMsg?.dm_channel_id || "").trim();
  const content = String(rawMsg?.content || "").trim();

  if (!dmChannelId || !content) {
    ws.send(JSON.stringify({ type: "error", error: "DM ou conteúdo inválido." }));
    return;
  }

  const participantIds = await getDmParticipantIds(dmChannelId);
  if (!participantIds.includes(senderId)) {
    ws.send(JSON.stringify({ type: "error", error: "Acesso negado a esta DM." }));
    return;
  }

  const inserted = await pool.query(
    `WITH new_msg AS (
       INSERT INTO messages (dm_channel_id, author_id, content)
       VALUES ($1, $2, $3)
       RETURNING id, dm_channel_id, author_id, content, edited_at, created_at
     )
     SELECT
       nm.id,
       nm.dm_channel_id,
       nm.dm_channel_id AS dm_id,
       nm.author_id,
       nm.author_id AS sender_id,
       u.username AS author_username,
       u.display_name AS author_display_name,
       nm.content,
       nm.edited_at,
       nm.created_at
     FROM new_msg nm
     JOIN users u ON u.id = nm.author_id`,
    [dmChannelId, senderId, content]
  );

  const message = inserted.rows[0];
  broadcastToUsers(participantIds, {
    type: "dm:new",
    data: message,
  });
}

async function handleChannelSend(senderId: string, rawMsg: any, ws: SocketWithUser) {
  const channelId = String(rawMsg?.channelId || rawMsg?.channel_id || "").trim();
  const content = String(rawMsg?.content || "").trim();

  if (!channelId || !content) {
    ws.send(JSON.stringify({ type: "error", error: "Canal ou conteúdo inválido." }));
    return;
  }

  const chRes = await pool.query(
    `SELECT c.id, c.server_id
     FROM channels c
     JOIN server_members sm ON sm.server_id = c.server_id AND sm.user_id = $2
     WHERE c.id = $1`,
    [channelId, senderId]
  );

  const channel = chRes.rows[0];
  if (!channel) {
    ws.send(JSON.stringify({ type: "error", error: "Acesso negado a este canal." }));
    return;
  }

  const inserted = await pool.query(
    `WITH new_msg AS (
       INSERT INTO messages (channel_id, author_id, content)
       VALUES ($1, $2, $3)
       RETURNING id, channel_id, author_id, content, edited_at, created_at
     )
     SELECT
       nm.id,
       nm.channel_id,
       nm.author_id,
       nm.author_id AS sender_id,
       u.username AS author_username,
       u.display_name AS author_display_name,
       nm.content,
       nm.edited_at,
       nm.created_at
     FROM new_msg nm
     JOIN users u ON u.id = nm.author_id`,
    [channelId, senderId, content]
  );

  const message = inserted.rows[0];
  await broadcastToChannelMembers(channelId, {
    type: "channel:new",
    data: {
      serverId: channel.server_id,
      message,
    },
  });
}

async function handleCallSignaling(senderId: string, msg: any, ws: SocketWithUser) {
  const scope: CallScope =
    msg?.type === "voice:join" || msg?.type === "voice:leave" || msg?.scope === "voice"
      ? "voice"
      : "dm";
  const targetId = String(msg?.targetId || msg?.channelId || "").trim();
  if (!targetId) return;

  if (msg.type === "voice:join") {
    await joinVoiceRoom(senderId, targetId, ws);
    return;
  }

  if (msg.type === "voice:leave") {
    leaveVoiceRoom(senderId, targetId);
    return;
  }

  if (msg.type === "call:start" && scope === "dm") {
    const participants = await getDmParticipantIds(targetId);
    if (!participants.includes(senderId)) return;

    const userRes = await pool.query(
      `SELECT username, display_name FROM users WHERE id = $1`,
      [senderId]
    );
    const sender = userRes.rows[0];

    for (const peerId of participants) {
      if (peerId !== senderId) {
        sendToUser(peerId, {
          type: "call:incoming",
          data: {
            scope: "dm",
            targetId,
            fromUserId: senderId,
            fromUsername: sender?.username,
            fromDisplayName: sender?.display_name,
            withVideo: Boolean(msg?.withVideo),
          },
        });
      }
    }
    return;
  }

  if (msg.type === "call:accept" && scope === "dm") {
    const participants = await getDmParticipantIds(targetId);
    if (!participants.includes(senderId)) return;

    const toUserId = String(msg?.toUserId || "");
    const targets = toUserId
      ? participants.filter((id) => id === toUserId && id !== senderId)
      : participants.filter((id) => id !== senderId);

    for (const peerId of targets) {
      sendToUser(peerId, {
        type: "call:accepted",
        data: {
          scope: "dm",
          targetId,
          fromUserId: senderId,
        },
      });
    }
    return;
  }

  if (msg.type === "call:decline" && scope === "dm") {
    const participants = await getDmParticipantIds(targetId);
    const toUserId = String(msg?.toUserId || "");
    const targets = toUserId
      ? participants.filter((id) => id === toUserId && id !== senderId)
      : participants.filter((id) => id !== senderId);

    for (const peerId of targets) {
      sendToUser(peerId, {
        type: "call:declined",
        data: {
          scope: "dm",
          targetId,
          fromUserId: senderId,
        },
      });
    }
    return;
  }

  if (msg.type === "call:leave") {
    if (scope === "voice") {
      leaveVoiceRoom(senderId, targetId);
      return;
    }
    const participants = await getDmParticipantIds(targetId);
    for (const peerId of participants) {
      if (peerId !== senderId) {
        sendToUser(peerId, {
          type: "call:ended",
          data: {
            scope: "dm",
            targetId,
            fromUserId: senderId,
          },
        });
      }
    }
    return;
  }

  if (
    msg.type === "webrtc:offer" ||
    msg.type === "webrtc:answer" ||
    msg.type === "webrtc:ice"
  ) {
    const explicitToUserId = String(msg?.toUserId || "");
    let candidatePeerIds: string[] = [];

    if (scope === "dm") {
      const participants = await getDmParticipantIds(targetId);
      if (!participants.includes(senderId)) return;
      candidatePeerIds = participants.filter((id) => id !== senderId);
    } else {
      const room = voiceRooms.get(targetId);
      if (!room || !room.has(senderId)) return;
      candidatePeerIds = Array.from(room).filter((id) => id !== senderId);
    }

    const recipients = explicitToUserId
      ? candidatePeerIds.filter((id) => id === explicitToUserId)
      : candidatePeerIds;

    for (const peerId of recipients) {
      sendToUser(peerId, {
        type: msg.type,
        data: {
          scope,
          targetId,
          fromUserId: senderId,
          offer: msg.offer,
          answer: msg.answer,
          candidate: msg.candidate,
        },
      });
    }
  }
}

export async function registerWsGateway(app: FastifyInstance) {
  app.get("/ws", { websocket: true }, async (socket, request) => {
    const ws = socket as SocketWithUser;
    const rawUrl = request.url || "";
    const queryString = rawUrl.includes("?") ? rawUrl.slice(rawUrl.indexOf("?")) : "";
    const params = new URLSearchParams(queryString);
    const token = params.get("token") || "";

    let userId = "";
    try {
      const decoded = app.jwt.verify<{ sub?: string }>(token);
      userId = String(decoded?.sub || "");
    } catch {
      userId = "";
    }

    if (!userId) {
      ws.close(4001, "Unauthorized");
      return;
    }

    ws.userId = userId;
    ws.isAlive = true;

    const wasOffline = !userSockets.has(userId) || userSockets.get(userId)!.size === 0;
    addUserSocket(userId, ws);

    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: "ready",
          data: { userId, app: "calvos-chat" },
        })
      );
    }

    await sendVoiceSnapshotToUser(userId);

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
        } else if (msg?.type === "dm:send") {
          await handleDmSend(userId, msg, ws);
        } else if (msg?.type === "channel:send") {
          await handleChannelSend(userId, msg, ws);
        } else if (msg?.type === "voice:state") {
          await handleVoiceState(userId, msg);
        } else if (msg?.type === "voice:move") {
          await handleVoiceMove(userId, msg, ws);
        } else if (msg?.type === "voice:kick") {
          await handleVoiceKick(userId, msg, ws);
        } else if (
          msg?.type === "call:start" ||
          msg?.type === "call:accept" ||
          msg?.type === "call:decline" ||
          msg?.type === "call:leave" ||
          msg?.type === "voice:join" ||
          msg?.type === "voice:leave" ||
          msg?.type === "webrtc:offer" ||
          msg?.type === "webrtc:answer" ||
          msg?.type === "webrtc:ice"
        ) {
          await handleCallSignaling(userId, msg, ws);
        }
      } catch (err) {
        console.error("[WS] Erro ao processar mensagem:", err);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "error", error: "Falha ao processar mensagem." }));
        }
      }
    });

    ws.on("close", async () => {
      removeUserSocket(userId, ws);
      const hasRemainingSocket = userSockets.has(userId) && userSockets.get(userId)!.size > 0;
      if (!hasRemainingSocket) {
        leaveVoiceRoom(userId);
        await broadcastPresence(userId, "offline");
      }
    });
  });

  const interval = setInterval(() => {
    for (const set of userSockets.values()) {
      for (const sock of set) {
        if (sock.isAlive === false) {
          sock.terminate();
          continue;
        }
        sock.isAlive = false;
        sock.ping();
      }
    }
  }, 30000);

  app.addHook("onClose", async () => {
    clearInterval(interval);
  });
}
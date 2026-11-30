import { FastifyInstance } from "fastify";
import { pool } from "../db/pool.js";
import {
  broadcastChannelMessageDeleted,
  broadcastChannelMessageUpdated,
} from "../ws/gateway.js";

async function requireAuth(request: any, reply: any) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.status(401).send({ error: "Token inválido ou ausente." });
  }
}

export async function serversRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  // Lista servidores em que o usuário participa (com canais)
  app.get("/servers", async (request) => {
    const userId = (request.user as { sub: string }).sub;

    const serversRes = await pool.query(
      `SELECT
         s.id,
         s.name,
         s.icon_url,
         s.owner_id,
         s.created_at,
         sm.role,
         COALESCE(
           json_agg(
             DISTINCT jsonb_build_object(
               'id', c.id,
               'server_id', c.server_id,
               'name', c.name,
               'type', c.type
             )
           ) FILTER (WHERE c.id IS NOT NULL),
           '[]'
         ) AS channels
       FROM servers s
       JOIN server_members sm ON sm.server_id = s.id AND sm.user_id = $1
       LEFT JOIN channels c ON c.server_id = s.id
       GROUP BY s.id, s.name, s.icon_url, s.owner_id, s.created_at, sm.role
       ORDER BY s.created_at ASC`,
      [userId]
    );

    return { servers: serversRes.rows };
  });

  // Lista servidores para descoberta/entrada rápida
  app.get("/servers/discover", async (request) => {
    const userId = (request.user as { sub: string }).sub;

    const res = await pool.query(
      `SELECT
         s.id,
         s.name,
         s.owner_id,
         COUNT(sm_all.user_id)::int AS member_count,
         EXISTS(
           SELECT 1 FROM server_members sm_me
           WHERE sm_me.server_id = s.id AND sm_me.user_id = $1
         ) AS is_member
       FROM servers s
       LEFT JOIN server_members sm_all ON sm_all.server_id = s.id
       GROUP BY s.id, s.name, s.owner_id
       ORDER BY s.created_at DESC
       LIMIT 30`,
      [userId]
    );

    return { servers: res.rows };
  });

  // Cria servidor + membro owner + canal inicial #geral
  app.post<{ Body: { name: string; iconUrl?: string } }>("/servers", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const name = request.body.name?.trim();
    const iconUrl = request.body.iconUrl?.trim() || null;

    if (!name || name.length < 2) {
      return reply.status(400).send({ error: "Nome do servidor deve ter ao menos 2 caracteres." });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const serverRes = await client.query(
        `INSERT INTO servers (name, icon_url, owner_id)
         VALUES ($1, $2, $3)
         RETURNING id, name, icon_url, owner_id, created_at`,
        [name, iconUrl, userId]
      );
      const server = serverRes.rows[0];

      await client.query(
        `INSERT INTO server_members (server_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [server.id, userId]
      );

      const channelRes = await client.query(
        `INSERT INTO channels (server_id, name, type)
         VALUES ($1, 'geral', 'text')
         RETURNING id, server_id, name, type, created_at`,
        [server.id]
      );

      await client.query("COMMIT");

      return reply.status(201).send({
        server: {
          ...server,
          role: "owner",
          channels: [channelRes.rows[0]],
        },
      });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });

  // Entrar em um servidor
  app.post<{ Params: { serverId: string } }>("/servers/:serverId/join", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { serverId } = request.params;

    const serverExists = await pool.query(`SELECT id, name FROM servers WHERE id = $1`, [serverId]);
    if (!serverExists.rows[0]) {
      return reply.status(404).send({ error: "Servidor não encontrado." });
    }

    await pool.query(
      `INSERT INTO server_members (server_id, user_id, role)
       VALUES ($1, $2, 'member')
       ON CONFLICT (server_id, user_id) DO NOTHING`,
      [serverId, userId]
    );

    return reply.send({ joined: true, serverId });
  });

  // Lista membros de um servidor com status atual
  app.get<{ Params: { serverId: string } }>(
    "/servers/:serverId/members",
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const { serverId } = request.params;

      const memberCheck = await pool.query(
        `SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2`,
        [serverId, userId]
      );

      if (memberCheck.rowCount === 0) {
        return reply.status(403).send({ error: "Você não é membro deste servidor." });
      }

      const membersRes = await pool.query(
        `SELECT
           u.id,
           u.username,
           u.display_name,
           u.avatar_url,
           u.status,
           sm.role,
           sm.joined_at
         FROM server_members sm
         JOIN users u ON u.id = sm.user_id
         WHERE sm.server_id = $1
         ORDER BY
           CASE WHEN sm.role = 'owner' THEN 0 ELSE 1 END,
           u.display_name ASC`,
        [serverId]
      );

      return { members: membersRes.rows };
    }
  );

  // Adiciona um membro ao servidor por username ou targetUserId
  app.post<{ Params: { serverId: string }; Body: { username?: string; targetUserId?: string } }>(
    "/servers/:serverId/members",
    async (request, reply) => {
      const currentUserId = (request.user as { sub: string }).sub;
      const { serverId } = request.params;
      const usernameInput = request.body.username?.trim().replace(/^@/, "").toLowerCase();
      const targetUserIdInput = request.body.targetUserId?.trim();

      if (!usernameInput && !targetUserIdInput) {
        return reply
          .status(400)
          .send({ error: "Informe username ou targetUserId para adicionar ao servidor." });
      }

      const serverRes = await pool.query(`SELECT id FROM servers WHERE id = $1`, [serverId]);
      if (!serverRes.rows[0]) {
        return reply.status(404).send({ error: "Servidor não encontrado." });
      }

      const callerMember = await pool.query(
        `SELECT role FROM server_members WHERE server_id = $1 AND user_id = $2`,
        [serverId, currentUserId]
      );
      if (callerMember.rowCount === 0) {
        return reply
          .status(403)
          .send({ error: "Apenas membros do servidor podem adicionar outros usuários." });
      }

      const targetRes = targetUserIdInput
        ? await pool.query(
            `SELECT id, username, display_name, avatar_url, status FROM users WHERE id = $1`,
            [targetUserIdInput]
          )
        : await pool.query(
            `SELECT id, username, display_name, avatar_url, status FROM users WHERE LOWER(username) = $1`,
            [usernameInput]
          );

      const targetUser = targetRes.rows[0];
      if (!targetUser) {
        return reply.status(404).send({ error: "Usuário não encontrado." });
      }

      const inserted = await pool.query(
        `INSERT INTO server_members (server_id, user_id, role)
         VALUES ($1, $2, 'member')
         ON CONFLICT (server_id, user_id) DO NOTHING
         RETURNING server_id, user_id, role, joined_at`,
        [serverId, targetUser.id]
      );

      if (inserted.rowCount === 0) {
        return reply.status(409).send({ error: "Esse usuário já é membro do servidor." });
      }

      return reply.status(201).send({
        member: {
          id: targetUser.id,
          username: targetUser.username,
          display_name: targetUser.display_name,
          avatar_url: targetUser.avatar_url,
          status: targetUser.status,
          role: inserted.rows[0].role,
          joined_at: inserted.rows[0].joined_at,
        },
      });
    }
  );

  // Cria canal de texto em um servidor (apenas membros)
  app.post<{ Params: { serverId: string }; Body: { name: string } }>(
    "/servers/:serverId/channels",
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const { serverId } = request.params;
      const rawName = request.body.name?.trim().toLowerCase() || "";
      const cleanName = rawName.replace(/\s+/g, "-").replace(/[^a-z0-9-_]/g, "");

      if (cleanName.length < 2) {
        return reply
          .status(400)
          .send({ error: "Nome do canal inválido (use ao menos 2 letras/números)." });
      }

      const memberCheck = await pool.query(
        `SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2`,
        [serverId, userId]
      );
      if (memberCheck.rowCount === 0) {
        return reply.status(403).send({ error: "Você não é membro deste servidor." });
      }

      const inserted = await pool.query(
        `INSERT INTO channels (server_id, name, type)
         VALUES ($1, $2, 'text')
         RETURNING id, server_id, name, type, created_at`,
        [serverId, cleanName]
      );

      return reply.status(201).send({ channel: inserted.rows[0] });
    }
  );

  // Lista mensagens de um canal de texto
  app.get<{ Params: { channelId: string }; Querystring: { limit?: string } }>(
    "/channels/:channelId/messages",
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const { channelId } = request.params;
      const limit = Math.min(Number(request.query.limit) || 50, 100);

      const accessCheck = await pool.query(
        `SELECT c.id
         FROM channels c
         JOIN server_members sm ON sm.server_id = c.server_id
         WHERE c.id = $1 AND sm.user_id = $2`,
        [channelId, userId]
      );

      if (accessCheck.rowCount === 0) {
        return reply.status(403).send({ error: "Acesso negado a este canal." });
      }

      const msgs = await pool.query(
        `SELECT
           cm.id,
           cm.channel_id,
           cm.author_id,
           u.username AS author_username,
           u.display_name AS author_display_name,
           cm.content,
           cm.edited_at,
           cm.created_at
         FROM channel_messages cm
         JOIN users u ON u.id = cm.author_id
         WHERE cm.channel_id = $1
         ORDER BY cm.created_at DESC
         LIMIT $2`,
        [channelId, limit]
      );

      return { messages: msgs.rows.reverse() };
    }
  );

  // Edita mensagem de um canal de texto (apenas o autor)
  app.patch<{
    Params: { channelId: string; messageId: string };
    Body: { content: string };
  }>("/channels/:channelId/messages/:messageId", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { channelId, messageId } = request.params;
    const content = request.body.content?.trim();

    if (!content) {
      return reply.status(400).send({ error: "O conteúdo da mensagem não pode ser vazio." });
    }

    const accessCheck = await pool.query(
      `SELECT c.id
       FROM channels c
       JOIN server_members sm ON sm.server_id = c.server_id
       WHERE c.id = $1 AND sm.user_id = $2`,
      [channelId, userId]
    );

    if (accessCheck.rowCount === 0) {
      return reply.status(403).send({ error: "Acesso negado a este canal." });
    }

    const msgRes = await pool.query(
      `SELECT id, author_id FROM channel_messages WHERE id = $1 AND channel_id = $2`,
      [messageId, channelId]
    );

    const existing = msgRes.rows[0];
    if (!existing) {
      return reply.status(404).send({ error: "Mensagem não encontrada." });
    }

    if (existing.author_id !== userId) {
      return reply.status(403).send({ error: "Você só pode editar as próprias mensagens." });
    }

    const updatedRes = await pool.query(
      `UPDATE channel_messages
       SET content = $1, edited_at = NOW()
       WHERE id = $2 AND channel_id = $3
       RETURNING id, channel_id, author_id, content, edited_at, created_at`,
      [content, messageId, channelId]
    );

    const updatedMessage = updatedRes.rows[0];

    broadcastChannelMessageUpdated(channelId, {
      id: updatedMessage.id,
      content: updatedMessage.content,
      edited_at: updatedMessage.edited_at,
    });

    return { message: updatedMessage };
  });

  // Exclui mensagem de um canal de texto (apenas o autor)
  app.delete<{
    Params: { channelId: string; messageId: string };
  }>("/channels/:channelId/messages/:messageId", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { channelId, messageId } = request.params;

    const accessCheck = await pool.query(
      `SELECT c.id
       FROM channels c
       JOIN server_members sm ON sm.server_id = c.server_id
       WHERE c.id = $1 AND sm.user_id = $2`,
      [channelId, userId]
    );

    if (accessCheck.rowCount === 0) {
      return reply.status(403).send({ error: "Acesso negado a este canal." });
    }

    const msgRes = await pool.query(
      `SELECT id, author_id FROM channel_messages WHERE id = $1 AND channel_id = $2`,
      [messageId, channelId]
    );

    const existing = msgRes.rows[0];
    if (!existing) {
      return reply.status(404).send({ error: "Mensagem não encontrada." });
    }

    if (existing.author_id !== userId) {
      return reply.status(403).send({ error: "Você só pode excluir as próprias mensagens." });
    }

    await pool.query(
      `DELETE FROM channel_messages WHERE id = $1 AND channel_id = $2`,
      [messageId, channelId]
    );

    broadcastChannelMessageDeleted(channelId, messageId);

    return reply.send({ deleted: true, id: messageId, channelId });
  });
}
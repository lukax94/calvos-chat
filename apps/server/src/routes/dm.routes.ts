import { FastifyInstance } from "fastify";
import { pool } from "../db/pool.js";
import {
  broadcastDmMessageDeleted,
  broadcastDmMessageUpdated,
} from "../ws/gateway.js";

async function requireAuth(request: any, reply: any) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.status(401).send({ error: "Token inválido ou ausente." });
  }
}

export async function dmRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  // Lista conversas diretas do usuário autenticado
  app.get("/dms", async (request) => {
    const userId = (request.user as { sub: string }).sub;

    const res = await pool.query(
      `SELECT
         dc.id,
         dc.id AS dm_channel_id,
         dc.created_at,
         COALESCE(
           json_agg(
             json_build_object(
               'id', u.id,
               'username', u.username,
               'display_name', u.display_name,
               'avatar_url', u.avatar_url,
               'status', u.status
             )
           ) FILTER (WHERE u.id IS NOT NULL),
           '[]'::json
         ) AS participants
       FROM dm_channels dc
       JOIN dm_participants dp_me
         ON dp_me.dm_channel_id = dc.id AND dp_me.user_id = $1
       LEFT JOIN dm_participants dp_all
         ON dp_all.dm_channel_id = dc.id
       LEFT JOIN users u
         ON u.id = dp_all.user_id
       GROUP BY dc.id, dc.created_at
       ORDER BY dc.created_at DESC`,
      [userId]
    );

    return { dms: res.rows };
  });

  // Abre ou cria uma conversa direta (DM) 1:1 com outro usuário
  app.post<{
    Body: { targetUserId?: string; userId?: string; recipientId?: string };
  }>("/dms", async (request, reply) => {
    const myUserId = String((request.user as { sub?: string })?.sub || "").trim();
    const body = request.body || {};
    const targetUserId = String(
      body.targetUserId || body.userId || body.recipientId || ""
    ).trim();

    if (!myUserId || !targetUserId || myUserId === targetUserId) {
      return reply.status(400).send({ error: "targetUserId inválido." });
    }

    const targetCheck = await pool.query(`SELECT id FROM users WHERE id = $1`, [
      targetUserId,
    ]);
    if (targetCheck.rowCount === 0) {
      return reply.status(404).send({ error: "Usuário de destino não encontrado." });
    }

    const existingRes = await pool.query(
      `SELECT dp1.dm_channel_id
       FROM dm_participants dp1
       JOIN dm_participants dp2 ON dp2.dm_channel_id = dp1.dm_channel_id
       JOIN dm_channels dc ON dc.id = dp1.dm_channel_id
       WHERE dp1.user_id = $1
         AND dp2.user_id = $2
         AND (
           SELECT COUNT(*)
           FROM dm_participants dp_cnt
           WHERE dp_cnt.dm_channel_id = dp1.dm_channel_id
         ) = 2
       LIMIT 1`,
      [myUserId, targetUserId]
    );

    if (existingRes.rows[0]?.dm_channel_id) {
      return reply.send({ dmChannelId: existingRes.rows[0].dm_channel_id });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const dmRes = await client.query(
        `INSERT INTO dm_channels DEFAULT VALUES RETURNING id`
      );
      const dmChannelId = dmRes.rows[0].id as string;

      await client.query(
        `INSERT INTO dm_participants (dm_channel_id, user_id)
         VALUES ($1, $2), ($1, $3)`,
        [dmChannelId, myUserId, targetUserId]
      );

      await client.query("COMMIT");
      return reply.status(201).send({ dmChannelId });
    } catch (err) {
      await client.query("ROLLBACK");
      request.log.error(err);
      return reply.status(500).send({ error: "Erro ao criar conversa direta." });
    } finally {
      client.release();
    }
  });

  // Lista mensagens de uma DM
  app.get<{ Params: { dmId: string }; Querystring: { limit?: string } }>(
    "/dms/:dmId/messages",
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const { dmId } = request.params;
      const limit = Math.min(Number(request.query.limit) || 50, 100);

      const memberCheck = await pool.query(
        `SELECT 1 FROM dm_participants WHERE dm_channel_id = $1 AND user_id = $2`,
        [dmId, userId]
      );

      if (memberCheck.rowCount === 0) {
        return reply.status(403).send({ error: "Acesso negado a esta conversa direta." });
      }

      const msgs = await pool.query(
        `SELECT
           m.id,
           m.dm_channel_id,
           m.dm_channel_id AS dm_id,
           m.author_id,
           m.author_id AS sender_id,
           u.username AS author_username,
           u.display_name AS author_display_name,
           m.content,
           m.edited_at,
           m.created_at
         FROM messages m
         JOIN users u ON u.id = m.author_id
         WHERE m.dm_channel_id = $1 AND m.channel_id IS NULL
         ORDER BY m.created_at DESC
         LIMIT $2`,
        [dmId, limit]
      );

      return { messages: msgs.rows.reverse() };
    }
  );

  // Edita mensagem em uma conversa direta (DM)
  app.patch<{
    Params: { dmId: string; messageId: string };
    Body: { content: string };
  }>("/dms/:dmId/messages/:messageId", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { dmId, messageId } = request.params;
    const content = request.body.content?.trim();

    if (!content) {
      return reply.status(400).send({ error: "O conteúdo da mensagem não pode ser vazio." });
    }

    const participantsRes = await pool.query(
      `SELECT user_id FROM dm_participants WHERE dm_channel_id = $1`,
      [dmId]
    );
    const participantIds = participantsRes.rows.map((r: { user_id: string }) => r.user_id);

    if (!participantIds.includes(userId)) {
      return reply.status(403).send({ error: "Acesso negado a esta conversa direta." });
    }

    const msgRes = await pool.query(
      `SELECT id, author_id
       FROM messages
       WHERE id = $1 AND dm_channel_id = $2 AND channel_id IS NULL`,
      [messageId, dmId]
    );

    const existing = msgRes.rows[0];
    if (!existing) {
      return reply.status(404).send({ error: "Mensagem não encontrada." });
    }

    if (existing.author_id !== userId) {
      return reply.status(403).send({ error: "Você só pode editar as próprias mensagens." });
    }

    const updatedRes = await pool.query(
      `UPDATE messages
       SET content = $1, edited_at = NOW()
       WHERE id = $2 AND dm_channel_id = $3 AND channel_id IS NULL
       RETURNING
         id,
         dm_channel_id,
         dm_channel_id AS dm_id,
         author_id,
         author_id AS sender_id,
         content,
         edited_at,
         created_at`,
      [content, messageId, dmId]
    );

    const updatedMessage = updatedRes.rows[0];

    broadcastDmMessageUpdated(participantIds, dmId, {
      id: updatedMessage.id,
      content: updatedMessage.content,
      edited_at: updatedMessage.edited_at,
    });

    return { message: updatedMessage };
  });

  // Exclui mensagem em uma conversa direta (DM)
  app.delete<{
    Params: { dmId: string; messageId: string };
  }>("/dms/:dmId/messages/:messageId", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { dmId, messageId } = request.params;

    const participantsRes = await pool.query(
      `SELECT user_id FROM dm_participants WHERE dm_channel_id = $1`,
      [dmId]
    );
    const participantIds = participantsRes.rows.map((r: { user_id: string }) => r.user_id);

    if (!participantIds.includes(userId)) {
      return reply.status(403).send({ error: "Acesso negado a esta conversa direta." });
    }

    const msgRes = await pool.query(
      `SELECT id, author_id
       FROM messages
       WHERE id = $1 AND dm_channel_id = $2 AND channel_id IS NULL`,
      [messageId, dmId]
    );

    const existing = msgRes.rows[0];
    if (!existing) {
      return reply.status(404).send({ error: "Mensagem não encontrada." });
    }

    if (existing.author_id !== userId) {
      return reply.status(403).send({ error: "Você só pode excluir as próprias mensagens." });
    }

    await pool.query(
      `DELETE FROM messages
       WHERE id = $1 AND dm_channel_id = $2 AND channel_id IS NULL`,
      [messageId, dmId]
    );

    broadcastDmMessageDeleted(participantIds, dmId, messageId);

    return reply.send({ deleted: true, id: messageId, dmId });
  });
}

// Alias opcional caso algum outro ponto importe `dmsRoutes`
export const dmsRoutes = dmRoutes;
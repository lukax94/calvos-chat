import { FastifyInstance } from "fastify";
import { pool } from "../db/pool.js";

async function requireAuth(request: any, reply: any) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.status(401).send({ error: "Token inválido ou ausente." });
  }
}

export async function dmRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  app.get("/dms", async (request) => {
    const userId = (request.user as { sub: string }).sub;

    const result = await pool.query(
      `SELECT
         dc.id AS dm_channel_id,
         dc.created_at,
         json_agg(
           json_build_object(
             'id', u.id,
             'username', u.username,
             'displayName', u.display_name,
             'avatarUrl', u.avatar_url,
             'status', u.status
           )
         ) AS participants
       FROM dm_channels dc
       JOIN dm_participants dp ON dp.dm_channel_id = dc.id
       JOIN dm_participants all_dp ON all_dp.dm_channel_id = dc.id
       JOIN users u ON u.id = all_dp.user_id
       WHERE dp.user_id = $1
       GROUP BY dc.id, dc.created_at
       ORDER BY dc.created_at DESC`,
      [userId]
    );

    return { dms: result.rows };
  });

  app.post<{ Body: { targetUserId: string } }>("/dms", async (request, reply) => {
    const currentUserId = (request.user as { sub: string }).sub;
    const { targetUserId } = request.body;

    if (!targetUserId || targetUserId === currentUserId) {
      return reply.status(400).send({ error: "targetUserId inválido." });
    }

    const existing = await pool.query(
      `SELECT dp1.dm_channel_id
       FROM dm_participants dp1
       JOIN dm_participants dp2 ON dp1.dm_channel_id = dp2.dm_channel_id
       WHERE dp1.user_id = $1
         AND dp2.user_id = $2
         AND (SELECT COUNT(*) FROM dm_participants WHERE dm_channel_id = dp1.dm_channel_id) = 2
       LIMIT 1`,
      [currentUserId, targetUserId]
    );

    if (existing.rows[0]) {
      return reply.send({ dmChannelId: existing.rows[0].dm_channel_id, created: false });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const dmRes = await client.query(`INSERT INTO dm_channels DEFAULT VALUES RETURNING id`);
      const dmChannelId = dmRes.rows[0].id;

      await client.query(
        `INSERT INTO dm_participants (dm_channel_id, user_id) VALUES ($1, $2), ($1, $3)`,
        [dmChannelId, currentUserId, targetUserId]
      );

      await client.query("COMMIT");
      return reply.status(201).send({ dmChannelId, created: true });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });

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
        return reply.status(403).send({ error: "Acesso negado a esta conversa." });
      }

      const msgs = await pool.query(
        `SELECT id, dm_channel_id, author_id, content, edited_at, created_at
         FROM messages
         WHERE dm_channel_id = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [dmId, limit]
      );

      return { messages: msgs.rows.reverse() };
    }
  );
}

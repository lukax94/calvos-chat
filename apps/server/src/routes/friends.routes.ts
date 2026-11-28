import { FastifyInstance } from "fastify";
import { pool } from "../db/pool.js";
import { sendToUser } from "../ws/gateway.js";

async function requireAuth(request: any, reply: any) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.status(401).send({ error: "Token inválido ou ausente." });
  }
}

export async function friendsRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  app.get("/friends", async (request) => {
    const currentUserId = (request.user as { sub: string }).sub;

    const friendsRes = await pool.query(
      `SELECT
         f.id AS friendship_id,
         f.updated_at AS since,
         u.id,
         u.username,
         u.display_name,
         u.avatar_url,
         u.status
       FROM friendships f
       JOIN users u
         ON u.id = CASE
           WHEN f.requester_id = $1 THEN f.addressee_id
           ELSE f.requester_id
         END
       WHERE f.status = 'accepted'
         AND (f.requester_id = $1 OR f.addressee_id = $1)
       ORDER BY u.display_name ASC`,
      [currentUserId]
    );

    const incomingRes = await pool.query(
      `SELECT
         f.id AS friendship_id,
         f.created_at,
         u.id AS requester_id,
         u.username,
         u.display_name,
         u.avatar_url,
         u.status
       FROM friendships f
       JOIN users u ON u.id = f.requester_id
       WHERE f.addressee_id = $1 AND f.status = 'pending'
       ORDER BY f.created_at DESC`,
      [currentUserId]
    );

    const outgoingRes = await pool.query(
      `SELECT
         f.id AS friendship_id,
         f.created_at,
         u.id AS addressee_id,
         u.username,
         u.display_name,
         u.avatar_url,
         u.status
       FROM friendships f
       JOIN users u ON u.id = f.addressee_id
       WHERE f.requester_id = $1 AND f.status = 'pending'
       ORDER BY f.created_at DESC`,
      [currentUserId]
    );

    return {
      friends: friendsRes.rows,
      incoming: incomingRes.rows,
      outgoing: outgoingRes.rows,
    };
  });

  app.post<{ Body: { targetUserId?: string; username?: string } }>(
    "/friends/request",
    async (request, reply) => {
      const currentUserId = (request.user as { sub: string }).sub;
      const targetUserIdInput = request.body.targetUserId?.trim();
      const usernameInput = request.body.username?.trim().toLowerCase();

      if (!targetUserIdInput && !usernameInput) {
        return reply
          .status(400)
          .send({ error: "Informe targetUserId ou username para enviar o pedido." });
      }

      const targetRes = targetUserIdInput
        ? await pool.query(`SELECT id, username, display_name FROM users WHERE id = $1`, [
            targetUserIdInput,
          ])
        : await pool.query(`SELECT id, username, display_name FROM users WHERE username = $1`, [
            usernameInput,
          ]);

      const targetUser = targetRes.rows[0];
      if (!targetUser) {
        return reply.status(404).send({ error: "Usuário alvo não encontrado." });
      }

      if (targetUser.id === currentUserId) {
        return reply
          .status(400)
          .send({ error: "Você não pode enviar solicitação de amizade para si mesmo." });
      }

      const existingRes = await pool.query(
        `SELECT id, requester_id, addressee_id, status
         FROM friendships
         WHERE (requester_id = $1 AND addressee_id = $2)
            OR (requester_id = $2 AND addressee_id = $1)
         LIMIT 1`,
        [currentUserId, targetUser.id]
      );

      const existing = existingRes.rows[0];
      if (existing) {
        if (existing.status === "accepted") {
          return reply.status(409).send({ error: "Vocês já são amigos." });
        }
        if (existing.status === "blocked") {
          return reply.status(403).send({ error: "Não é possível enviar solicitação." });
        }
        if (existing.requester_id === currentUserId) {
          return reply.status(409).send({ error: "Solicitação já enviada." });
        }
        return reply.status(409).send({
          error: "Esse usuário já enviou um pedido para você. Aceite ou recuse nas pendências.",
          friendshipId: existing.id,
        });
      }

      const requesterRes = await pool.query(
        `SELECT id, username, display_name, avatar_url, status FROM users WHERE id = $1`,
        [currentUserId]
      );
      const requester = requesterRes.rows[0];

      const inserted = await pool.query(
        `INSERT INTO friendships (requester_id, addressee_id, status)
         VALUES ($1, $2, 'pending')
         RETURNING id, requester_id, addressee_id, status, created_at`,
        [currentUserId, targetUser.id]
      );

      const friendship = inserted.rows[0];

      sendToUser(targetUser.id, {
        type: "friend:request",
        data: {
          friendship_id: friendship.id,
          created_at: friendship.created_at,
          requester_id: requester.id,
          username: requester.username,
          display_name: requester.display_name,
          avatar_url: requester.avatar_url,
          status: requester.status,
        },
      });

      return reply.status(201).send({
        friendship,
        target: {
          id: targetUser.id,
          username: targetUser.username,
          displayName: targetUser.display_name,
        },
      });
    }
  );

  app.post<{ Params: { friendshipId: string } }>(
    "/friends/:friendshipId/accept",
    async (request, reply) => {
      const currentUserId = (request.user as { sub: string }).sub;
      const { friendshipId } = request.params;

      const updated = await pool.query(
        `UPDATE friendships
         SET status = 'accepted', updated_at = NOW()
         WHERE id = $1
           AND addressee_id = $2
           AND status = 'pending'
         RETURNING id, requester_id, addressee_id, status, updated_at`,
        [friendshipId, currentUserId]
      );

      if (updated.rowCount === 0) {
        return reply.status(404).send({
          error: "Solicitação pendente não encontrada para este usuário.",
        });
      }

      const row = updated.rows[0];
      const accepterRes = await pool.query(
        `SELECT id, username, display_name, avatar_url, status FROM users WHERE id = $1`,
        [currentUserId]
      );
      const accepter = accepterRes.rows[0];

      sendToUser(row.requester_id, {
        type: "friend:accepted",
        data: {
          friendship_id: row.id,
          since: row.updated_at,
          id: accepter.id,
          username: accepter.username,
          display_name: accepter.display_name,
          avatar_url: accepter.avatar_url,
          status: accepter.status,
        },
      });

      return reply.send({ friendship: row });
    }
  );

  app.post<{ Params: { friendshipId: string } }>(
    "/friends/:friendshipId/decline",
    async (request, reply) => {
      const currentUserId = (request.user as { sub: string }).sub;
      const { friendshipId } = request.params;

      const deleted = await pool.query(
        `DELETE FROM friendships
         WHERE id = $1
           AND addressee_id = $2
           AND status = 'pending'
         RETURNING id`,
        [friendshipId, currentUserId]
      );

      if (deleted.rowCount === 0) {
        return reply.status(404).send({
          error: "Solicitação pendente não encontrada para este usuário.",
        });
      }

      return reply.send({ declined: true, friendshipId: deleted.rows[0].id });
    }
  );
}

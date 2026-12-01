import { FastifyInstance } from "fastify";
import { pool } from "../db/pool.js";
import { broadcastToUsers } from "../ws/gateway.js";

async function requireAuth(request: any, reply: any) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.status(401).send({ error: "Token inválido ou ausente." });
  }
}

async function getRelatedUserIds(userId: string): Promise<string[]> {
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

interface UpdateAvatarBody {
  avatarUrl?: string | null;
  avatar_url?: string | null;
}

export async function usersRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  // Busca usuários por username ou display_name (exclui o próprio usuário)
  app.get<{ Querystring: { q?: string } }>("/users/search", async (request, reply) => {
    const currentUserId = (request.user as { sub: string }).sub;
    const q = (request.query.q || "").trim().toLowerCase();

    if (q.length < 2) {
      return reply.status(400).send({ error: "Informe ao menos 2 caracteres em ?q=" });
    }

    const pattern = `%${q}%`;
    const result = await pool.query(
      `SELECT id, username, display_name, avatar_url, status
       FROM users
       WHERE id <> $1
         AND (LOWER(username) LIKE $2 OR LOWER(display_name) LIKE $2)
       ORDER BY username ASC
       LIMIT 20`,
      [currentUserId, pattern]
    );

    return { users: result.rows };
  });

  async function handleUpdateAvatar(request: any, reply: any) {
    const currentUserId = String((request.user as { sub?: string })?.sub || "");
    const body = (request.body || {}) as UpdateAvatarBody;
    const raw = body.avatarUrl !== undefined ? body.avatarUrl : body.avatar_url;
    const avatarUrl = typeof raw === "string" && raw.trim() ? raw.trim() : null;

    const updated = await pool.query(
      `UPDATE users
       SET avatar_url = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING id, email, username, display_name, avatar_url, status, created_at`,
      [avatarUrl, currentUserId]
    );

    const user = updated.rows[0];
    if (!user) {
      return reply.status(404).send({ error: "Usuário não encontrado." });
    }

    const relatedIds = await getRelatedUserIds(currentUserId);
    broadcastToUsers(relatedIds, {
      type: "user:avatar:updated",
      data: {
        userId: user.id,
        avatar_url: user.avatar_url,
      },
    });

    return reply.send({ user });
  }

  app.patch<{ Body: UpdateAvatarBody }>("/users/me/avatar", handleUpdateAvatar);
  app.patch<{ Body: UpdateAvatarBody }>("/auth/me/avatar", handleUpdateAvatar);
}
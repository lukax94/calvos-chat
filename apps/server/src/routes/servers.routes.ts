import { FastifyInstance } from "fastify";
import { pool } from "../db/pool.js";
import { broadcastToUsers, sendToUser } from "../ws/gateway.js";

async function requireAuth(request: any, reply: any) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.status(401).send({ error: "Token inválido ou ausente." });
  }
}

async function getMemberRole(serverId: string, userId: string): Promise<string | null> {
  const res = await pool.query(
    `SELECT role FROM server_members WHERE server_id = $1 AND user_id = $2`,
    [serverId, userId]
  );
  return (res.rows[0]?.role as string | undefined) ?? null;
}

function isStaffOrOwner(role: string | null): boolean {
  return role === "owner" || role === "admin" || role === "moderator";
}

function isAdminOrOwner(role: string | null): boolean {
  return role === "owner" || role === "admin";
}

async function getActiveBan(serverId: string, userId: string) {
  await pool.query(
    `DELETE FROM server_bans
     WHERE server_id = $1
       AND user_id = $2
       AND expires_at IS NOT NULL
       AND expires_at <= NOW()`,
    [serverId, userId]
  );

  const res = await pool.query(
    `SELECT id, server_id, user_id, banned_by, reason, expires_at, created_at
     FROM server_bans
     WHERE server_id = $1 AND user_id = $2`,
    [serverId, userId]
  );
  return res.rows[0] || null;
}

async function getServerMemberIds(serverId: string): Promise<string[]> {
  const res = await pool.query(`SELECT user_id FROM server_members WHERE server_id = $1`, [
    serverId,
  ]);
  return res.rows.map((r: { user_id: string }) => r.user_id);
}

export async function serversRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  // Lista servidores onde o usuário é membro e não está banido permanentemente
  app.get("/servers", async (request) => {
    const userId = (request.user as { sub: string }).sub;

    await pool.query(
      `DELETE FROM server_bans
       WHERE user_id = $1 AND expires_at IS NOT NULL AND expires_at <= NOW()`,
      [userId]
    );

    const serversRes = await pool.query(
      `SELECT
         s.id,
         s.name,
         s.icon_url,
         s.owner_id,
         s.created_at,
         sm.role,
         CASE
           WHEN sb.id IS NOT NULL AND sb.expires_at IS NOT NULL AND sb.expires_at > NOW()
           THEN sb.reason
           ELSE NULL
         END AS temp_ban_reason,
         CASE
           WHEN sb.id IS NOT NULL AND sb.expires_at IS NOT NULL AND sb.expires_at > NOW()
           THEN sb.expires_at
           ELSE NULL
         END AS temp_ban_expires_at
       FROM servers s
       JOIN server_members sm ON sm.server_id = s.id
       LEFT JOIN server_bans sb ON sb.server_id = s.id AND sb.user_id = $1
       WHERE sm.user_id = $1
         AND NOT (sb.id IS NOT NULL AND sb.expires_at IS NULL)
       ORDER BY s.created_at ASC`,
      [userId]
    );

    const servers = serversRes.rows;
    if (servers.length === 0) {
      return { servers: [] };
    }

    const serverIds = servers.map((s: { id: string }) => s.id);
    const channelsRes = await pool.query(
      `SELECT id, server_id, name, type, created_at
       FROM channels
       WHERE server_id = ANY($1::uuid[])
       ORDER BY created_at ASC`,
      [serverIds]
    );

    const byServer = new Map<string, any[]>();
    for (const ch of channelsRes.rows) {
      const list = byServer.get(ch.server_id) || [];
      list.push(ch);
      byServer.set(ch.server_id, list);
    }

    return {
      servers: servers.map((s: any) => ({
        ...s,
        channels: byServer.get(s.id) || [],
      })),
    };
  });

  // Descobrir servidores públicos/existentes
  app.get("/servers/discover", async (request) => {
    const userId = (request.user as { sub: string }).sub;

    const res = await pool.query(
      `SELECT
         s.id,
         s.name,
         s.icon_url,
         s.owner_id,
         COUNT(sm_all.user_id)::int AS member_count,
         BOOL_OR(sm_all.user_id = $1) AS is_member
       FROM servers s
       LEFT JOIN server_members sm_all ON sm_all.server_id = s.id
       LEFT JOIN server_bans sb ON sb.server_id = s.id AND sb.user_id = $1
       WHERE sb.id IS NULL
       GROUP BY s.id
       ORDER BY s.created_at DESC`,
      [userId]
    );

    return { servers: res.rows };
  });

  // Criar servidor com canais padrão (# geral e Sala de Voz)
  app.post<{ Body: { name?: string; iconUrl?: string | null } }>(
    "/servers",
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const name = String(request.body?.name || "").trim();
      const iconUrl =
        typeof request.body?.iconUrl === "string" && request.body.iconUrl.trim()
          ? request.body.iconUrl.trim()
          : null;

      if (name.length < 2) {
        return reply.status(400).send({ error: "Nome do servidor deve ter ao menos 2 caracteres." });
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        const srvRes = await client.query(
          `INSERT INTO servers (name, icon_url, owner_id)
           VALUES ($1, $2, $3)
           RETURNING id, name, icon_url, owner_id, created_at`,
          [name, iconUrl, userId]
        );
        const server = srvRes.rows[0];

        await client.query(
          `INSERT INTO server_members (server_id, user_id, role)
           VALUES ($1, $2, 'owner')`,
          [server.id, userId]
        );

        const ch1 = await client.query(
          `INSERT INTO channels (server_id, name, type)
           VALUES ($1, 'geral', 'text')
           RETURNING id, server_id, name, type, created_at`,
          [server.id]
        );

        const ch2 = await client.query(
          `INSERT INTO channels (server_id, name, type)
           VALUES ($1, 'Sala de Voz', 'voice')
           RETURNING id, server_id, name, type, created_at`,
          [server.id]
        );

        await client.query("COMMIT");

        return reply.status(201).send({
          server: {
            ...server,
            role: "owner",
            channels: [ch1.rows[0], ch2.rows[0]],
          },
        });
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }
  );

  // Atualizar configurações gerais do servidor (apenas owner ou admin)
  app.patch<{ Params: { serverId: string }; Body: { name?: string; iconUrl?: string | null } }>(
    "/servers/:serverId",
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const { serverId } = request.params;
      const role = await getMemberRole(serverId, userId);

      if (!isAdminOrOwner(role)) {
        return reply
          .status(403)
          .send({ error: "Apenas o dono ou administrador podem editar o servidor." });
      }

      const currentRes = await pool.query(
        `SELECT id, name, icon_url, owner_id, created_at FROM servers WHERE id = $1`,
        [serverId]
      );
      const current = currentRes.rows[0];
      if (!current) {
        return reply.status(404).send({ error: "Servidor não encontrado." });
      }

      const nextName =
        request.body?.name !== undefined ? String(request.body.name).trim() : current.name;
      if (nextName.length < 2) {
        return reply.status(400).send({ error: "Nome do servidor deve ter ao menos 2 caracteres." });
      }

      const nextIconUrl =
        request.body?.iconUrl !== undefined
          ? typeof request.body.iconUrl === "string" && request.body.iconUrl.trim()
            ? request.body.iconUrl.trim()
            : null
          : current.icon_url;

      const updated = await pool.query(
        `UPDATE servers
         SET name = $1, icon_url = $2
         WHERE id = $3
         RETURNING id, name, icon_url, owner_id, created_at`,
        [nextName, nextIconUrl, serverId]
      );

      const memberIds = await getServerMemberIds(serverId);
      broadcastToUsers(memberIds, {
        type: "server:updated",
        data: { server: updated.rows[0] },
      });

      return reply.send({ server: updated.rows[0] });
    }
  );

  // Excluir servidor (apenas owner)
  app.delete<{ Params: { serverId: string } }>("/servers/:serverId", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { serverId } = request.params;
    const role = await getMemberRole(serverId, userId);

    if (role !== "owner") {
      return reply
        .status(403)
        .send({ error: "Apenas o dono do servidor pode excluir o servidor." });
    }

    const memberIds = await getServerMemberIds(serverId);
    const deleted = await pool.query(
      `DELETE FROM servers WHERE id = $1 AND owner_id = $2 RETURNING id`,
      [serverId, userId]
    );

    if (!deleted.rows[0]) {
      return reply.status(404).send({ error: "Servidor não encontrado." });
    }

    broadcastToUsers(memberIds, {
      type: "server:deleted",
      data: { serverId },
    });

    return reply.send({ deleted: true, serverId });
  });

  // Sair do servidor (membros, moderadores e admins; dono não pode sair diretamente)
  app.post<{ Params: { serverId: string } }>("/servers/:serverId/leave", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { serverId } = request.params;
    const role = await getMemberRole(serverId, userId);

    if (!role) {
      return reply.status(404).send({ error: "Você não participa deste servidor." });
    }

    if (role === "owner") {
      return reply.status(400).send({
        error: "O dono não pode sair do próprio servidor. Exclua o servidor se desejar encerrá-lo.",
      });
    }

    await pool.query(`DELETE FROM server_members WHERE server_id = $1 AND user_id = $2`, [
      serverId,
      userId,
    ]);

    const remainingIds = await getServerMemberIds(serverId);
    broadcastToUsers(remainingIds, {
      type: "server:member:left",
      data: { serverId, userId },
    });

    return reply.send({ left: true, serverId });
  });

  // Entrar em servidor (bloqueia se banido ativamente)
  app.post<{ Params: { serverId: string } }>("/servers/:serverId/join", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { serverId } = request.params;

    const srvRes = await pool.query(`SELECT id FROM servers WHERE id = $1`, [serverId]);
    if (!srvRes.rows[0]) {
      return reply.status(404).send({ error: "Servidor não encontrado." });
    }

    const activeBan = await getActiveBan(serverId, userId);
    if (activeBan) {
      return reply.status(403).send({
        error: activeBan.expires_at
          ? `Você está banido temporariamente deste servidor até ${new Date(
              activeBan.expires_at
            ).toLocaleString()}.`
          : "Você está banido permanentemente deste servidor.",
      });
    }

    await pool.query(
      `INSERT INTO server_members (server_id, user_id, role)
       VALUES ($1, $2, 'member')
       ON CONFLICT (server_id, user_id) DO NOTHING`,
      [serverId, userId]
    );

    return reply.send({ joined: true, serverId });
  });

  // Criar canal (owner, admin ou moderator)
  app.post<{
    Params: { serverId: string };
    Body: { name?: string; type?: "text" | "voice" };
  }>("/servers/:serverId/channels", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { serverId } = request.params;
    const role = await getMemberRole(serverId, userId);

    if (!isStaffOrOwner(role)) {
      return reply.status(403).send({ error: "Sem permissão para criar canais." });
    }

    const name = String(request.body?.name || "").trim();
    const type = request.body?.type === "voice" ? "voice" : "text";
    if (name.length < 2) {
      return reply.status(400).send({ error: "Nome do canal deve ter ao menos 2 caracteres." });
    }

    const res = await pool.query(
      `INSERT INTO channels (server_id, name, type)
       VALUES ($1, $2, $3)
       RETURNING id, server_id, name, type, created_at`,
      [serverId, name, type]
    );

    const channel = res.rows[0];
    const memberIds = await getServerMemberIds(serverId);
    broadcastToUsers(memberIds, {
      type: "channel:created",
      data: { serverId, channel },
    });

    return reply.status(201).send({ channel });
  });

  // Editar canal (owner, admin ou moderator)
  app.patch<{
    Params: { serverId: string; channelId: string };
    Body: { name?: string };
  }>("/servers/:serverId/channels/:channelId", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { serverId, channelId } = request.params;
    const role = await getMemberRole(serverId, userId);

    if (!isStaffOrOwner(role)) {
      return reply.status(403).send({ error: "Sem permissão para editar canais." });
    }

    const name = String(request.body?.name || "").trim();
    if (name.length < 2) {
      return reply.status(400).send({ error: "Nome do canal deve ter ao menos 2 caracteres." });
    }

    const res = await pool.query(
      `UPDATE channels
       SET name = $1
       WHERE id = $2 AND server_id = $3
       RETURNING id, server_id, name, type, created_at`,
      [name, channelId, serverId]
    );

    const channel = res.rows[0];
    if (!channel) {
      return reply.status(404).send({ error: "Canal não encontrado." });
    }

    const memberIds = await getServerMemberIds(serverId);
    broadcastToUsers(memberIds, {
      type: "channel:renamed",
      data: { serverId, channel },
    });

    return reply.send({ channel });
  });

  // Excluir canal (owner, admin ou moderator)
  app.delete<{ Params: { serverId: string; channelId: string } }>(
    "/servers/:serverId/channels/:channelId",
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const { serverId, channelId } = request.params;
      const role = await getMemberRole(serverId, userId);

      if (!isStaffOrOwner(role)) {
        return reply.status(403).send({ error: "Sem permissão para excluir canais." });
      }

      const deleted = await pool.query(
        `DELETE FROM channels
         WHERE id = $1 AND server_id = $2
         RETURNING id, server_id`,
        [channelId, serverId]
      );

      if (!deleted.rows[0]) {
        return reply.status(404).send({ error: "Canal não encontrado." });
      }

      const memberIds = await getServerMemberIds(serverId);
      broadcastToUsers(memberIds, {
        type: "channel:removed",
        data: { serverId, channelId },
      });

      return reply.send({ deleted: true, channelId });
    }
  );

  // Listar membros do servidor
  app.get<{ Params: { serverId: string } }>("/servers/:serverId/members", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { serverId } = request.params;
    const role = await getMemberRole(serverId, userId);

    if (!role) {
      return reply.status(403).send({ error: "Acesso negado a este servidor." });
    }

    const res = await pool.query(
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
         CASE sm.role
           WHEN 'owner' THEN 0
           WHEN 'admin' THEN 1
           WHEN 'moderator' THEN 2
           ELSE 3
         END,
         u.display_name ASC`,
      [serverId]
    );

    return { members: res.rows };
  });

  // Delegar/alterar cargo de membro (apenas owner; cargos: admin, moderator, member)
  app.patch<{
    Params: { serverId: string; userId: string };
    Body: { role?: string };
  }>("/servers/:serverId/members/:userId/role", async (request, reply) => {
    const actorId = (request.user as { sub: string }).sub;
    const { serverId, userId: targetUserId } = request.params;
    const actorRole = await getMemberRole(serverId, actorId);

    if (actorRole !== "owner") {
      return reply
        .status(403)
        .send({ error: "Apenas o dono do servidor pode delegar cargos." });
    }

    if (!targetUserId || targetUserId === actorId) {
      return reply.status(400).send({ error: "Não é possível alterar o cargo do dono." });
    }

    const nextRole = String(request.body?.role || "").trim().toLowerCase();
    if (nextRole !== "admin" && nextRole !== "moderator" && nextRole !== "member") {
      return reply
        .status(400)
        .send({ error: "Cargo inválido. Use 'admin', 'moderator' ou 'member'." });
    }

    const updated = await pool.query(
      `UPDATE server_members
       SET role = $1
       WHERE server_id = $2 AND user_id = $3 AND role <> 'owner'
       RETURNING server_id, user_id, role, joined_at`,
      [nextRole, serverId, targetUserId]
    );

    if (!updated.rows[0]) {
      return reply.status(404).send({ error: "Membro não encontrado neste servidor." });
    }

    const memberIds = await getServerMemberIds(serverId);
    broadcastToUsers(memberIds, {
      type: "server:member:role",
      data: {
        serverId,
        userId: targetUserId,
        role: nextRole,
      },
    });

    return reply.send({ member: updated.rows[0] });
  });

  // Adicionar membro ao servidor
  app.post<{
    Params: { serverId: string };
    Body: { username?: string; targetUserId?: string };
  }>("/servers/:serverId/members", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { serverId } = request.params;
    const actorRole = await getMemberRole(serverId, userId);

    if (!actorRole) {
      return reply.status(403).send({ error: "Acesso negado a este servidor." });
    }

    const cleanUsername = String(request.body?.username || "")
      .trim()
      .replace(/^@/, "")
      .toLowerCase();
    const targetIdFromBody = String(request.body?.targetUserId || "").trim();

    const targetRes = cleanUsername
      ? await pool.query(
          `SELECT id, username, display_name, avatar_url, status FROM users WHERE LOWER(username) = $1`,
          [cleanUsername]
        )
      : targetIdFromBody
        ? await pool.query(
            `SELECT id, username, display_name, avatar_url, status FROM users WHERE id = $1`,
            [targetIdFromBody]
          )
        : { rows: [] };

    const targetUser = targetRes.rows[0];
    if (!targetUser) {
      return reply.status(404).send({ error: "Usuário não encontrado." });
    }

    const activeBan = await getActiveBan(serverId, targetUser.id);
    if (activeBan) {
      return reply
        .status(400)
        .send({ error: "Este usuário está banido deste servidor no momento." });
    }

    await pool.query(
      `INSERT INTO server_members (server_id, user_id, role)
       VALUES ($1, $2, 'member')
       ON CONFLICT (server_id, user_id) DO NOTHING`,
      [serverId, targetUser.id]
    );

    const memberRes = await pool.query(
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
       WHERE sm.server_id = $1 AND sm.user_id = $2`,
      [serverId, targetUser.id]
    );

    return reply.status(201).send({ member: memberRes.rows[0] });
  });

  // Listar banidos do servidor (apenas owner ou admin)
  app.get<{ Params: { serverId: string } }>("/servers/:serverId/bans", async (request, reply) => {
    const userId = (request.user as { sub: string }).sub;
    const { serverId } = request.params;
    const role = await getMemberRole(serverId, userId);

    if (!isAdminOrOwner(role)) {
      return reply.status(403).send({ error: "Sem permissão para ver banimentos." });
    }

    await pool.query(
      `DELETE FROM server_bans
       WHERE server_id = $1 AND expires_at IS NOT NULL AND expires_at <= NOW()`,
      [serverId]
    );

    const res = await pool.query(
      `SELECT
         sb.id,
         sb.server_id,
         sb.user_id,
         u.username,
         u.display_name,
         u.avatar_url,
         sb.reason,
         sb.expires_at,
         sb.created_at
       FROM server_bans sb
       JOIN users u ON u.id = sb.user_id
       WHERE sb.server_id = $1
       ORDER BY sb.created_at DESC`,
      [serverId]
    );

    return { bans: res.rows };
  });

  // Banir usuário temporária ou permanentemente (apenas owner ou admin)
  app.post<{
    Params: { serverId: string };
    Body: {
      targetUserId: string;
      reason?: string | null;
      durationMinutes?: number | null;
    };
  }>("/servers/:serverId/bans", async (request, reply) => {
    const actorId = (request.user as { sub: string }).sub;
    const { serverId } = request.params;
    const actorRole = await getMemberRole(serverId, actorId);

    if (!isAdminOrOwner(actorRole)) {
      return reply
        .status(403)
        .send({ error: "Apenas o dono ou administrador podem banir usuários." });
    }

    const targetUserId = String(request.body?.targetUserId || "").trim();
    if (!targetUserId || targetUserId === actorId) {
      return reply.status(400).send({ error: "Usuário alvo inválido." });
    }

    const targetRole = await getMemberRole(serverId, targetUserId);
    if (targetRole === "owner") {
      return reply.status(403).send({ error: "Não é possível banir o dono do servidor." });
    }
    if (actorRole === "admin" && targetRole === "admin") {
      return reply
        .status(403)
        .send({ error: "Administrador não pode banir outro administrador." });
    }

    const rawReason = request.body?.reason;
    const reason = typeof rawReason === "string" && rawReason.trim() ? rawReason.trim() : null;

    const rawDuration = request.body?.durationMinutes;
    const durationMinutes =
      typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration > 0
        ? Math.floor(rawDuration)
        : null;

    const expiresAt = durationMinutes
      ? new Date(Date.now() + durationMinutes * 60 * 1000).toISOString()
      : null;

    const isTemporaryBan = Boolean(expiresAt);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const banRes = await client.query(
        `INSERT INTO server_bans (server_id, user_id, banned_by, reason, expires_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (server_id, user_id) DO UPDATE
           SET banned_by = EXCLUDED.banned_by,
               reason = EXCLUDED.reason,
               expires_at = EXCLUDED.expires_at,
               created_at = NOW()
         RETURNING id, server_id, user_id, banned_by, reason, expires_at, created_at`,
        [serverId, targetUserId, actorId, reason, expiresAt]
      );

      if (!isTemporaryBan) {
        await client.query(
          `DELETE FROM server_members WHERE server_id = $1 AND user_id = $2`,
          [serverId, targetUserId]
        );

        const srvInfoRes = await client.query(
          `SELECT name FROM servers WHERE id = $1`,
          [serverId]
        );
        const serverName = srvInfoRes.rows[0]?.name || "Servidor";

        const existingDmRes = await client.query(
          `SELECT dp1.dm_channel_id
           FROM dm_participants dp1
           JOIN dm_participants dp2
             ON dp2.dm_channel_id = dp1.dm_channel_id
           WHERE dp1.user_id = $1
             AND dp2.user_id = $2
             AND dp1.user_id <> dp2.user_id
           LIMIT 1`,
          [actorId, targetUserId]
        );

        let dmChannelId: string = existingDmRes.rows[0]?.dm_channel_id || "";
        if (!dmChannelId) {
          const createdDm = await client.query(
            `INSERT INTO dm_channels DEFAULT VALUES RETURNING id`
          );
          dmChannelId = createdDm.rows[0].id;

          await client.query(
            `INSERT INTO dm_participants (dm_channel_id, user_id)
             VALUES ($1, $2), ($1, $3)`,
            [dmChannelId, actorId, targetUserId]
          );
        }

        const banNoticeContent =
          `Você foi banido permanentemente do servidor "${serverName}". ` +
          `Motivo: ${reason || "Não informado"}.`;

        const dmMsgRes = await client.query(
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
          [dmChannelId, actorId, banNoticeContent]
        );

        await client.query("COMMIT");

        const remainingIds = await getServerMemberIds(serverId);
        broadcastToUsers(remainingIds, {
          type: "server:member:banned",
          data: { serverId, userId: targetUserId, expiresAt: null },
        });

        sendToUser(targetUserId, {
          type: "server:banned",
          data: { serverId, reason, expiresAt: null },
        });

        if (dmMsgRes.rows[0]) {
          broadcastToUsers([actorId, targetUserId], {
            type: "dm:new",
            data: dmMsgRes.rows[0],
          });
        }

        return reply.status(201).send({ ban: banRes.rows[0] });
      }

      await client.query("COMMIT");

      sendToUser(targetUserId, {
        type: "server:member:temp_banned",
        data: {
          serverId,
          userId: targetUserId,
          reason,
          expiresAt,
        },
      });

      return reply.status(201).send({ ban: banRes.rows[0] });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });

  // Remover banimento de usuário (apenas owner ou admin)
  app.delete<{ Params: { serverId: string; userId: string } }>(
    "/servers/:serverId/bans/:userId",
    async (request, reply) => {
      const actorId = (request.user as { sub: string }).sub;
      const { serverId, userId: targetUserId } = request.params;
      const actorRole = await getMemberRole(serverId, actorId);

      if (!isAdminOrOwner(actorRole)) {
        return reply.status(403).send({ error: "Sem permissão para revogar banimentos." });
      }

      await pool.query(`DELETE FROM server_bans WHERE server_id = $1 AND user_id = $2`, [
        serverId,
        targetUserId,
      ]);

      return reply.send({ unbanned: true, serverId, userId: targetUserId });
    }
  );
}
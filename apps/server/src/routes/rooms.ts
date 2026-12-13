import { type RoomInfoResponse, roomCodeSchema, roomCreateSchema } from "@codeshare/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "../config.js";
import { roomCodeLogFields } from "../lib/logger.js";
import { clientIpFromRequest } from "../lib/networkSecurity.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";
import { RoomCapacityError } from "../models/roomStoreErrors.js";

interface RoomRouteOptions {
  config: Config;
  roomStore: RoomStore;
}

const STORE_UNAVAILABLE_MESSAGE = "Rooms are unavailable right now. Try again shortly.";

export async function roomRoutes(app: FastifyInstance, opts: RoomRouteOptions): Promise<void> {
  app.post(
    "/rooms",
    {
      config: {
        rateLimit: {
          max: opts.config.RATE_LIMIT_ROOM_CREATE,
          timeWindow: "1 hour",
        },
      },
    },
    async (request, reply) => {
      const result = roomCreateSchema.safeParse(request.body);
      if (!result.success) {
        return reply.status(400).send({ error: result.error.flatten().fieldErrors });
      }
      let room: Room;
      try {
        room = await opts.roomStore.create(result.data.mode, {
          hostDisplayName: result.data.displayName,
        });
      } catch (err) {
        return rejectCreate({ request, reply, opts, mode: result.data.mode, err });
      }
      request.log.info(
        {
          event: "room_created",
          ...roomCodeLogFields(room.roomCode, opts.config.NODE_ENV),
          mode: room.mode,
          client_ip: clientIpFromRequest(request, opts.config),
        },
        "Room created",
      );
      return reply.status(201).send({ roomCode: room.roomCode });
    },
  );

  app.get<{ Params: { roomCode: string } }>(
    "/rooms/:roomCode",
    {
      config: {
        rateLimit: {
          max: opts.config.RATE_LIMIT_ROOM_LOOKUP,
          timeWindow: "1 minute",
        },
      },
    },
    async (request, reply) => {
      const roomCode = roomCodeSchema.safeParse(request.params.roomCode);
      let room: Room | undefined;
      try {
        room = roomCode.success ? await opts.roomStore.get(roomCode.data) : undefined;
      } catch (err) {
        request.log.error({
          event: "room_lookup_failed",
          err,
          ...roomCodeLogFields(request.params.roomCode, opts.config.NODE_ENV),
        });
        return reply.status(503).send({ error: STORE_UNAVAILABLE_MESSAGE });
      }
      request.log.info({
        event: "room_lookup_completed",
        ...roomCodeLogFields(request.params.roomCode, opts.config.NODE_ENV),
        exists: Boolean(room),
      });
      if (!room) {
        return { exists: false } satisfies RoomInfoResponse;
      }
      return {
        exists: true,
        mode: room.mode,
        userCount: room.occupiedUserCount(),
        maxUsers: room.maxUsers,
        hostDisplayName: room.hostDisplayName,
      } satisfies RoomInfoResponse;
    },
  );
}

interface CreateRejection {
  request: FastifyRequest;
  reply: FastifyReply;
  opts: RoomRouteOptions;
  mode: string;
  err: unknown;
}

function rejectCreate({ request, reply, opts, mode, err }: CreateRejection): FastifyReply {
  const clientIp = clientIpFromRequest(request, opts.config);
  if (err instanceof RoomCapacityError) {
    request.log.warn(
      {
        event: "room_create_rejected",
        reason: "max_active_rooms_reached",
        max_active_rooms: opts.config.MAX_ACTIVE_ROOMS,
        mode,
        client_ip: clientIp,
      },
      "Room creation rejected",
    );
    return reply.status(503).send({ error: "Server is at capacity. Please try again later." });
  }

  request.log.error(
    { event: "room_create_failed", err, mode, client_ip: clientIp },
    "Room creation failed",
  );
  return reply.status(503).send({ error: STORE_UNAVAILABLE_MESSAGE });
}

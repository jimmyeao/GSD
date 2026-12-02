/**
 * Push events to every open socket of a user (Video Studio progress from
 * REST-started jobs). server.js joins each socket to `user:<id>` and hands
 * the Socket.IO server over with setIo().
 */

let io = null;

export function setIo(server) { io = server; }
export const userRoom = (userId) => `user:${userId}`;

/** Emit `event` to all of the user's sockets (no-op before setIo / in tests). */
export function emitToUser(userId, event, payload) {
  io?.to(userRoom(userId)).emit(event, payload);
}

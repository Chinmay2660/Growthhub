import { jsonError } from "@/lib/utils";
import { clearSessionCookie } from "@/lib/session";

export function getAuthUserId(request: Request): string | null {
  return request.headers.get("x-user-id");
}

export function requireAuthUserId(request: Request): string {
  const userId = getAuthUserId(request);
  if (!userId) throw new Error("Unauthorized");
  return userId;
}

export function unauthorized() {
  return jsonError("Unauthorized", 401);
}

/**
 * The session is valid but its user is gone from this database (reseeded DB, or a cookie from another app on
 * localhost, since cookies ignore the port). Answer 401 and clear the cookie so the client signs out cleanly
 * instead of showing "User not found".
 */
export function staleSession() {
  const response = jsonError("Your session has expired. Please sign in again.", 401);
  response.headers.set("Set-Cookie", clearSessionCookie());
  return response;
}

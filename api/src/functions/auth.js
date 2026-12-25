import { app } from "@azure/functions";
import { editSchedule, search } from "../admin.js";
import { complete, login, logout, me, readSettings } from "../auth.js";
import { guide, tuneIn } from "../channel.js";
import { postChat, readChat } from "../chat.js";
import { readClock, readSync, reportSync } from "../sync.js";

// "anonymous" only means no Functions key is needed; the handlers do the real checks.
function route(name, method, path, handler) {
  app.http(name, {
    route: path,
    methods: [method],
    authLevel: "anonymous",
    handler: async (request, context) => {
      try {
        const res = await handler(request, readSettings(process.env), (message) => context.error(message));
        return { ...res, headers: { ...res.headers, "cache-control": "no-store" } };
      } catch (err) {
        context.error(`${name} failed`, err);
        return { status: 500, jsonBody: { error: "failed" } };
      }
    },
  });
}

route("login", "GET", "auth/login", login);
route("complete", "POST", "auth/complete", complete);
route("logout", "POST", "auth/logout", logout);
route("me", "GET", "me", me);
route("tune-in", "GET", "channel/tune-in", tuneIn);
route("guide", "GET", "channel/guide", guide);
route("search", "GET", "channel/search", search);
route("schedule-edit", "POST", "channel/schedule", editSchedule);
route("chat-read", "GET", "chat", readChat);
route("chat-post", "POST", "chat", postChat);
route("clock", "GET", "clock", readClock);
route("sync-read", "GET", "channel/sync", readSync);
route("sync-report", "POST", "channel/sync", reportSync);

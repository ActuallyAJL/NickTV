// Prints the two IDs NickTV needs for each Plex server an account can use. Approve the sign-in
// in a browser, as the server's owner or anyone it is shared with. Nothing is saved.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { claimToken, createPin, getAccount, getServers } from "../api/src/plex.js";

const clientId = randomUUID();
const pin = await createPin(clientId);
console.log(`Approve the sign-in here (within 30 minutes):\n\n${pin.url}\n`);

let token = null;
for (let i = 0; i < 900 && !token; i++) {
  await sleep(2000);
  token = await claimToken(clientId, pin.id).catch(() => null); // Keep trying if the connection drops.
}
if (!token) throw new Error("The sign-in wasn't approved in time.");

const servers = await getServers(clientId, token, await getAccount(clientId, token));
if (!servers.length) console.log("This account can't use any Plex servers.");
for (const { name, id, ownerId, url, kinds } of servers) {
  console.log(`${name}\n  PLEX_SERVER_ID  ${id}\n  PLEX_OWNER_ID   ${ownerId}`);
  // Where NickTV would stream from, and what Plex listed (sign-in needs an HTTPS internet one).
  console.log(`  address         ${url ?? "none usable"}\n  listed          ${kinds.join(", ") || "none"}`);
}

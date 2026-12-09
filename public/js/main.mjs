// Picks the screen for the address and loads its data.
import { $ } from "./dom.mjs";
import { view, signedOut } from "./api.mjs";
import { problem } from "./chrome.mjs";
import { signInScreen } from "./signin.mjs";
import { homeScreen } from "./home.mjs";
import { todayScreen } from "./today.mjs";
import { pollScreen } from "./poll.mjs";
import { createScreen } from "./create.mjs";
import { adminScreen } from "./admin.mjs";

// Older versions kept a name and "which answer is mine" in the browser; nothing is kept there now.
try {
  localStorage.removeItem("recnight.name");
  localStorage.removeItem("recnight.mine");
} catch {}

const path = location.pathname.replace(/\/+$/, "") || "/";

async function start() {
  $("humanBox").hidden = true;
  const invite = /^\/invite\/([\w-]+)$/.exec(path);
  if (invite) return signInScreen({ invite: invite[1] });
  // /p/<name>-<id>/today: the poll's today page.
  const todayPath = /^\/p\/([^/]+)\/today$/.exec(path);
  // /p/<name>-<id>, or the older /p/<creator>/<name>-<id>: only the id counts.
  const poll = todayPath ? null : /^\/p\/(?:[^/]+\/)?([^/]+)$/.exec(path);
  let params, screen;
  if (path === "/") [params, screen] = [{}, homeScreen];
  else if (path === "/new") [params, screen] = [{}, createScreen];
  else if (path === "/admin") [params, screen] = [{ view: "admin" }, adminScreen];
  else if (todayPath) {
    const id = todayPath[1].split("-").pop();
    [params, screen] = [{ view: "today", id }, (d) => todayScreen(d, id)];
  } else if (poll) {
    // ?as=member or ?as=owner: "View as", for admins and owners (the server ignores it otherwise).
    const as = new URLSearchParams(location.search).get("as");
    [params, screen] = [{ view: "poll", id: poll[1].split("-").pop(), ...(as ? { as } : {}) }, pollScreen];
  }
  else return problem("Nothing here", "This address does not lead to a page.");
  try {
    screen(await view(params));
  } catch (err) {
    if (signedOut(err)) return signInScreen({ signin: err.json.signin });
    if (err.status === 404 && todayPath) return problem("Nothing here", "This poll has no today page, or you are not in it.");
    if (err.status === 404) return problem("Poll not found", "This poll does not exist, or you are not in it. Ask its owner to add your address.");
    problem("The page did not load", err.message, { href: location.pathname, text: "Try again" });
  }
}
start();

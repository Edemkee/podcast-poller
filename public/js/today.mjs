// The poll's "today" page (/p/<poll>/today): its question, today's date, and a big yes or no
// (green or red), in Hungarian or English. Yes means today is the poll's decided day.
import { $, h, fill, setTabIcon } from "./dom.mjs";
import { view } from "./api.mjs";

const WORDS = {
  hu: { yes: "Igen", no: "Nem", or: " vagy ", locale: "hu-HU", open: "Az időpont még nem biztos. Nézd meg a szavazást a részletekért." },
  en: { yes: "Yes", no: "No", or: " or ", locale: "en-GB", open: "The time isn't settled yet. Check the poll for details." },
};

export function todayScreen(data, pollId) {
  document.body.classList.add("today-page");
  let v = data;
  function render() {
    const w = WORDS[v.lang] || WORDS.hu;
    document.title = v.text;
    setTabIcon(v.icon);
    document.documentElement.lang = v.lang;
    const date = new Date(`${v.today}T12:00:00Z`).toLocaleDateString(w.locale, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
    fill($("screen"), h("div", { class: "today-view" },
      h("h1", {}, h("a", { href: v.pollUrl, title: v.name }, v.text)),
      // The date, then the start time (or the times still tied).
      h("p", { class: "today-date", id: "todayDate" }, h("time", { datetime: v.today }, date),
        (v.times || []).length ? `, ${v.times.join(w.or)}` : null),
      // Green yes, yellow yes* (the time is open), red no.
      h("p", { class: `today-answer ${v.answer ? (v.timeOpen ? "maybe" : "yes") : "no"}`, id: "todayAnswer" }, v.answer ? w.yes : w.no, v.timeOpen ? h("span", { class: "star" }, "*") : null),
      v.timeOpen ? h("p", { class: "today-note", id: "todayNote" }, "* ", h("a", { href: v.pollUrl }, w.open)) : null));
  }
  render();
  // Stays right when left open: checks again every 5 minutes (and so after midnight).
  setInterval(async () => {
    try {
      v = await view({ view: "today", id: pollId });
      render();
    } catch {}
  }, 5 * 60 * 1000);
}

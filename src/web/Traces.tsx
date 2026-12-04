import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Branch, Entry } from "../shared/Api.ts";
import * as Crew from "../shared/Crew.ts";
import * as Status from "../shared/Status.ts";
import * as Trace from "../shared/Trace.ts";
import * as Api from "./api.ts";
import { clock, day } from "./format.ts";
import { agent, speaker, useLive, useNow, useVisible } from "./hooks.ts";
import * as Limits from "../shared/Limits.ts";

const first = 60;

const far = Limits.WebTraces.far;

const marks = {
  error: "!",
  funds: "$",
  machine: "▣",
  message: "❯",
  output: "‹",
  status: "·",
  steer: "➤",
  thinking: "∴",
  tool: "›",
} as const;

function named(who: string | null) {
  return who ?? "lead";
}

type Kept = { earlier: boolean; entries: readonly Entry[]; tip: number };

function Trail(props: {
  following: boolean;
  id: string;
  kept: Map<string, Kept>;
  stir: number;
  turn?: number | undefined;
  who: string | undefined;
}) {
  const { id, turn, who } = props;
  const cacheKey = `${id}:${who ?? ""}:${turn ?? ""}`;
  const scope = { ...(who === undefined ? {} : { who }), ...(turn === undefined ? {} : { turn }) };
  const held = props.kept.get(cacheKey);
  const [entries, setEntries] = useState<readonly Entry[] | undefined>(held?.entries);
  const [earlier, setEarlier] = useState(held?.earlier ?? false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<number>();
  const [tries, setTries] = useState(0);
  const [away, setAway] = useState(false);
  const now = useNow(Limits.Clock.minuteMs);
  const tip = useRef(held?.tip ?? 0);
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const anchor = useRef<number | undefined>(undefined);
  const filled = useRef(0);

  const merge = useCallback(
    (list: readonly Entry[]) => {
      for (const entry of list) tip.current = Math.max(tip.current, entry.seq);
      setEntries((held = []) => {
        const seen = new Set(held.map((entry) => entry.seq));
        const fresh = list.filter(
          (entry) =>
            entry.seq > 0 &&
            !seen.has(entry.seq) &&
            (who === undefined || speaker(entry.who) === who),
        );
        return fresh.length ? [...held, ...fresh].sort((a, b) => a.seq - b.seq) : held;
      });
    },
    [who],
  );

  useEffect(() => {
    let alive = true;
    setFailed(false);
    const known = props.kept.get(cacheKey);
    const read = known
      ? Api.feed(id, known.tip, scope).then((page) => merge(page.entries))
      : Promise.all([
          Api.feed(id, 0, { before: far, limit: first, ...scope }),
          who === undefined && turn === undefined
            ? undefined
            : Api.feed(id, 0, { before: far, limit: 1 }),
        ]).then(([page, newest]) => {
          if (!alive) return;
          tip.current = Math.max(tip.current, page.next, newest?.next ?? 0);
          setEarlier(page.entries.length >= first);
          merge(page.entries);
        });
    read.catch(() => alive && !known && setFailed(true));
    return () => {
      alive = false;
    };
  }, [cacheKey, id, who, turn, tries]);

  useEffect(() => {
    if (entries) props.kept.set(cacheKey, { earlier, entries, tip: tip.current });
  }, [cacheKey, entries, earlier]);

  const loaded = entries !== undefined;
  useEffect(() => {
    if (!props.stir || !loaded) return;
    let alive = true;
    Api.feed(id, tip.current, scope).then(
      (page) => alive && merge(page.entries),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [props.stir, loaded]);

  const live = useLive(
    id,
    props.following && loaded,
    (entry) => merge([entry]),
    () => tip.current,
  );

  const back = useCallback(() => {
    const oldest = entries?.[0]?.seq;
    if (busy || oldest === undefined) return;
    setBusy(true);
    Api.feed(id, 0, { before: oldest, ...scope })
      .then(
        (page) => {
          const element = box.current;
          anchor.current = element ? element.scrollHeight - element.scrollTop : undefined;
          setEarlier(page.entries.length >= Limits.WebTraces.page);
          merge(page.entries);
        },
        () => undefined,
      )
      .finally(() => setBusy(false));
  }, [busy, entries, id, merge, turn, who]);

  const rows = useMemo(() => Trace.rows(entries ?? []), [entries]);

  useEffect(() => {
    if (
      !loaded ||
      busy ||
      !earlier ||
      rows.length >= Limits.WebTraces.filledRows ||
      filled.current >= Limits.WebTraces.fills
    )
      return;
    filled.current += 1;
    back();
  }, [loaded, busy, earlier, rows.length]);

  const streams =
    live.at === "live"
      ? Object.entries(live.streams).filter(
          ([name, stream]) =>
            (who === undefined || name === who) && (stream.thinking || stream.text || stream.input),
        )
      : [];
  const writing = streams
    .map(([, stream]) => stream.thinking.length + stream.text.length + stream.input.length)
    .join();

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    if (anchor.current !== undefined) {
      element.scrollTop = element.scrollHeight - anchor.current;
      anchor.current = undefined;
    } else if (pinned.current) element.scrollTop = element.scrollHeight;
  }, [rows, writing, open]);

  const jump = () => {
    const element = box.current;
    if (!element) return;
    pinned.current = true;
    setAway(false);
    element.scrollTop = element.scrollHeight;
  };

  return (
    <div className="traces-wrap">
      <div
        aria-busy={!loaded && !failed}
        className="traces-box"
        onScroll={(event) => {
          const element = event.currentTarget;
          const bottom =
            element.scrollHeight - element.scrollTop - element.clientHeight <
            Limits.WebTraces.pinnedPx;
          pinned.current = bottom;
          setAway(
            !bottom && element.scrollHeight > element.clientHeight + Limits.WebTraces.pinnedPx,
          );
        }}
        ref={box}
      >
        {failed ? (
          <button
            className="traces-note"
            onClick={() => setTries((count) => count + 1)}
            type="button"
          >
            Can't load the traces. Try again ↻
          </button>
        ) : !loaded ? (
          <p className="traces-note traces-loading" role="status">
            {turn !== undefined ? "Loading steps…" : "Loading traces…"}
          </p>
        ) : !rows.length && !streams.length ? (
          <p className="traces-note">
            {turn !== undefined
              ? props.following
                ? "Nothing from this turn yet. Its steps show up here as it takes them."
                : "No steps were kept from this turn."
              : who === undefined
                ? "Nothing yet. Every step the agents take shows up here."
                : "Nothing from this agent yet."}
          </p>
        ) : null}
        {earlier && rows.length > 0 && (
          <button className="traces-earlier" disabled={busy} onClick={back} type="button">
            {busy ? "Loading…" : "Earlier"}
          </button>
        )}
        {rows.length > 0 && (
          <ol className="trace-rows">
            {rows.map((row) => (
              <li data-kind={row.kind} data-open={open === row.seq || undefined} key={row.seq}>
                <button
                  aria-expanded={open === row.seq}
                  onClick={() => setOpen(open === row.seq ? undefined : row.seq)}
                  title={`${day(row.at, now)} ${clock(row.at)}`}
                  type="button"
                >
                  <time>{clock(row.at).slice(0, Limits.WebTraces.clockChars)}</time>
                  <b>{named(row.who)}</b>
                  <i aria-hidden="true">{marks[row.kind]}</i>
                  <span>{row.text}</span>
                  {row.count > 1 && <em>×{row.count.toLocaleString("en-US")}</em>}
                </button>
                {open === row.seq && <pre>{Trace.shown(row)}</pre>}
              </li>
            ))}
          </ol>
        )}
        {streams.map(([name, stream]) => (
          <p
            className="trace-live"
            data-channel={stream.thinking ? "thinking" : stream.text ? "text" : "input"}
            key={name}
          >
            <b>{name === agent ? "lead" : name}</b>
            <span>
              {stream.thinking || stream.text || stream.input}
              <i aria-hidden="true" className="trace-caret" />
            </span>
          </p>
        ))}
      </div>
      {away && rows.length > 0 && (
        <button className="traces-jump" onClick={jump} type="button">
          ↓ Latest
        </button>
      )}
    </div>
  );
}

export function state(word: Status.Word) {
  return word === "Working" ? "live" : word === "Stuck" ? "stalled" : "idle";
}

export function Traces(props: {
  branches: readonly Branch[] | undefined;
  id: string;
  label?: string;
  running: boolean;
  stir: number;
  visible: boolean;
  word: Status.Word;
}) {
  const titleId = useId();
  const [who, setWho] = useState<string>();
  const kept = useRef(new Map<string, Kept>()).current;
  const shown = useVisible();
  useEffect(() => {
    setWho(undefined);
  }, [props.id]);
  const crew = (props.branches ?? []).filter((branch) => branch.parent === null);
  const chip = (to: string | undefined, label: string, quiet = false) => (
    <button
      aria-pressed={who === to}
      data-quiet={quiet || undefined}
      key={to ?? ""}
      onClick={() => setWho(to)}
      type="button"
    >
      {label}
    </button>
  );
  return (
    <section aria-labelledby={titleId} className="traces">
      <header className="traces-head">
        <h2 id={titleId}>Traces</h2>
        <span className="traces-state" data-mood={state(props.word)}>
          {props.label ?? Status.pill(props.word)}
        </span>
        {crew.length > 0 && (
          <nav aria-label="Agent" className="traces-who">
            {chip(undefined, "All")}
            {chip(agent, "lead")}
            {crew.map((branch) =>
              chip(
                branch.who,
                Crew.title(branch),
                branch.state !== "pending" && branch.state !== "running",
              ),
            )}
          </nav>
        )}
      </header>
      <Trail
        following={props.running && props.visible && shown}
        id={props.id}
        kept={kept}
        key={`${props.id}:${who ?? ""}`}
        stir={props.stir}
        who={who}
      />
    </section>
  );
}

export function Steps(props: { id: string; live: boolean; n: number }) {
  const kept = useRef(new Map<string, Kept>()).current;
  const shown = useVisible();
  return (
    <Trail
      following={props.live && shown}
      id={props.id}
      kept={kept}
      key={`${props.id}:${props.n}`}
      stir={0}
      turn={props.n}
      who={undefined}
    />
  );
}

export function Lead(props: {
  branches: readonly Branch[] | undefined;
  id: string;
  label?: string;
  onClose: () => void;
  running: boolean;
  stir: number;
  word: Status.Word;
}) {
  return (
    <aside aria-label="The AI's steps" className="chat-thread lead-thread">
      <header className="thread-head">
        <button
          aria-label="Close the AI's steps"
          className="thread-close"
          onClick={props.onClose}
          type="button"
        >
          <span aria-hidden="true" className="thread-x">
            ×
          </span>
          <span aria-hidden="true" className="thread-back">
            ‹
          </span>
        </button>
        <p>
          <b>AI · lead</b>
          <span>Every step it takes, as it takes it</span>
        </p>
      </header>
      <div className="thread-body lead-thread-body">
        <Traces
          branches={props.branches}
          id={props.id}
          {...(props.label === undefined ? {} : { label: props.label })}
          running={props.running}
          stir={props.stir}
          visible
          word={props.word}
        />
      </div>
    </aside>
  );
}

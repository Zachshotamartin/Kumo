import { ArrowLeft, LockSimple } from "@phosphor-icons/react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { Shape } from "../../classes/shape";
import { normalizeShape, shapeBounds } from "../../editor/geometry";
import { isEffectivelyHidden } from "../../editor/hierarchy";
import { safeExternalUrl, shapesInPrototypeFrame } from "../../editor/prototype";
import { redeemPrototype } from "../../services/platformRepository";
import ui from "../ui/Ui.module.css";
import styles from "./PrototypeShareView.module.css";

const SharedPrototype = ({ token }: { token: string }) => {
  const [password, setPassword] = useState("");
  const [attempt, setAttempt] = useState<{ password: string } | null>(null);
  const [pending, setPending] = useState(true);
  const [prototype, setPrototype] = useState<Awaited<ReturnType<typeof redeemPrototype>> | null>(null);
  const [trail, setTrail] = useState<string[]>([]);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void redeemPrototype(token, attempt?.password ?? "").then((result) => {
      if (!active) return;
      setPrototype(result);
      setNeedsPassword(false);
      setError(null);
    }).catch((caught) => {
      if (!active) return;
      const message = caught instanceof Error ? caught.message : "Prototype could not be opened.";
      const protectedLink = /password/i.test(message);
      setNeedsPassword(protectedLink);
      setError(!protectedLink || attempt ? message : null);
    }).finally(() => {
      if (active) setPending(false);
    });
    return () => { active = false; };
  }, [token, attempt]);

  const shapes = useMemo(() => Object.values((prototype?.document.nodes ?? {}) as Record<string, Shape>)
    .map(normalizeShape), [prototype]);
  const frames = useMemo(() => shapes.filter((shape) => shape.type === "frame" && !isEffectivelyHidden(shapes, shape))
    .sort((left, right) => left.zIndex - right.zIndex || left.id.localeCompare(right.id)), [shapes]);
  const frameId = trail.at(-1) ?? prototype?.startShapeId;
  const frame = frames.find((candidate) => candidate.id === frameId)
    ?? frames.find((candidate) => candidate.prototypeStart) ?? frames[0];
  const layers = useMemo(() => frame ? shapesInPrototypeFrame(shapes, frame.id)
    .filter((shape) => shape.id !== frame.id && !isEffectivelyHidden(shapes, shape))
    .sort((left, right) => left.zIndex - right.zIndex || left.id.localeCompare(right.id)) : [], [shapes, frame]);
  const bounds = frame && shapeBounds(frame);

  return <main className={styles.page} data-device={prototype?.deviceFrame ?? "none"}>
    <header>
      <button type="button" className={`${ui.button} ${ui.buttonGhost}`} onClick={() => {
        const url = new URL(window.location.href);
        url.searchParams.delete("prototype");
        window.location.assign(url.toString());
      }}><ArrowLeft aria-hidden="true" /> Back to Kumo</button>
      <strong>{prototype?.title ?? "Prototype"}</strong>
      <span>{frames.length} screens</span>
    </header>
    {needsPassword && <form className={styles.password} onSubmit={(event) => {
      event.preventDefault();
      setPending(true);
      setError(null);
      setAttempt({ password });
    }}>
      <LockSimple aria-hidden="true" /><h1>Password protected</h1>
      <input aria-label="Prototype password" autoComplete="current-password" type="password" value={password}
        onChange={(event) => setPassword(event.target.value)} />
      <button className={`${ui.button} ${ui.buttonPrimary}`} type="submit" disabled={pending}>Open prototype</button>
    </form>}
    {pending && !needsPassword && <p role="status">Opening prototype…</p>}
    {frame && bounds && <div className={styles.device}><div className={styles.stage}
      style={{ aspectRatio: `${Math.max(1, bounds.width)} / ${Math.max(1, bounds.height)}`, background: frame.backgroundColor ?? "#fff" }}>
      {layers.map((shape) => {
        const item = shapeBounds(shape);
        const interaction = shape.prototypeInteractions?.find((candidate) => candidate.trigger === "click");
        const style: CSSProperties = {
          left: `${(item.x - bounds.x) / Math.max(1, bounds.width) * 100}%`,
          top: `${(item.y - bounds.y) / Math.max(1, bounds.height) * 100}%`,
          width: `${item.width / Math.max(1, bounds.width) * 100}%`,
          height: `${item.height / Math.max(1, bounds.height) * 100}%`,
          background: shape.backgroundColor ?? "transparent",
          borderRadius: shape.type === "ellipse" ? "50%" : shape.borderRadius,
          color: shape.color,
        };
        const label = shape.name ?? shape.text ?? shape.type;
        const content = shape.type === "text" ? shape.text : null;
        if (!interaction) return <div key={shape.id} className={styles.layer} style={style}
          role={shape.type === "text" ? undefined : "img"} aria-label={shape.type === "text" ? undefined : label}>{content}</div>;
        return <button key={shape.id} type="button" className={styles.layer} aria-label={label} style={style} onClick={() => {
          if (interaction.action === "back") setTrail((current) => current.slice(0, -1));
          else if (interaction.action === "open-url" && interaction.url) {
            const url = safeExternalUrl(interaction.url);
            if (url) window.open(url, "_blank", "noopener,noreferrer");
          } else if (interaction.destinationId && frames.some((candidate) => candidate.id === interaction.destinationId)) {
            setTrail((current) => [...current, interaction.destinationId!]);
          }
        }}>{content}</button>;
      })}
    </div></div>}
    {prototype && !frame && <p>This prototype has no frames yet.</p>}
    {error && <p className={styles.error} role="alert">{error}</p>}
  </main>;
};

const PrototypeShareView = ({ token }: { token: string }) => <SharedPrototype key={token} token={token} />;
export default PrototypeShareView;

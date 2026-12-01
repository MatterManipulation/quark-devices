import { IconFrame, Icon as MatterIcon, type IconName as MatterIconName } from "@matter/ui";
import "./icons.css";

const SHARED = {
  back: "chevronLeft",
  link: "link",
  check: "check",
  copy: "copy",
  logs: "logs",
  reload: "reload",
  menu: "sliders",
  close: "close",
  play: "run",
  warn: "warning",
  trash: "delete",
  more: "more",
  fit: "focus",
} as const satisfies Record<string, MatterIconName>;

const PATHS = {
  home: "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0",
  recents: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2z",
  rotate:
    "M12 5H6a2 2 0 0 0-2 2v3M9 8l3-3-3-3M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2",
  sun: "M8 12a4 4 0 1 0 8 0a4 4 0 1 0 -8 0M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41",
  moon: "M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401",
  camera:
    "M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4zM9 13a3 3 0 1 0 6 0a3 3 0 1 0 -6 0",
  power: "M12 2v10M18.4 6.6a9 9 0 1 1-12.77.04",
} as const;

export type IconName = keyof typeof SHARED | keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: 16 | 28 }) {
  const className = `devices-icon devices-icon-${size}`;
  return name in SHARED ? (
    <MatterIcon name={SHARED[name as keyof typeof SHARED]} className={className} />
  ) : (
    <IconFrame className={className}>
      <path d={PATHS[name as keyof typeof PATHS]} />
    </IconFrame>
  );
}

/** Matter's dotted mark, turning a step at a time while an agent acts on the device. */
export function AgentMark({ label }: { label: string }) {
  const dots = Array.from({ length: 8 }, (_, index) => {
    const angle = (index / 8) * Math.PI * 2;
    return { x: 7 + Math.cos(angle) * 5, y: 7 + Math.sin(angle) * 5 };
  });
  return (
    <svg
      className="devices-agent-mark"
      width={14}
      height={14}
      viewBox="0 0 14 14"
      role="img"
      aria-label={label}
    >
      <title>{label}</title>
      {dots.map((dot) => (
        <circle key={`${dot.x}-${dot.y}`} cx={dot.x} cy={dot.y} r={1.15} fill="currentColor" />
      ))}
      <circle cx={7} cy={7} r={1.6} fill="currentColor" />
    </svg>
  );
}

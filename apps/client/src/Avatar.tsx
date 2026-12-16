import type { RalseiAppearanceConfig } from "@requena-bots/shared";

export function Avatar({ appearance: a }: { appearance: RalseiAppearanceConfig }) {
  const shadow = a.furVariant === "shadow";
  const fur = shadow ? "#363441" : "#fffcf6";
  const ink = shadow ? "#fff" : "#292335";
  return (
    <svg
      viewBox="0 0 64 64"
      aria-hidden="true"
      className="avatar"
      style={{ background: a.accentGlowColor + "42" }}
    >
      <g transform={a.wearingHat ? "translate(3 9) scale(.91)" : undefined}>
        <ellipse cx="32" cy="61" rx="18" ry="15" fill={a.robeColor} />
        <ellipse cx="32" cy="51" rx="15" ry="7" fill={a.scarfColor} />
        <g fill={fur} stroke="#29233520">
          <path d="M22 18Q7 16 4 41C3 52 16 52 18 42L24 25M42 18Q57 16 60 41C61 52 48 52 46 42L40 25" />
          <ellipse cx="32" cy="31" rx="21" ry="19" />
        </g>
        {a.wearingHat ? (
          <path
            fill={a.hatColor}
            d="M1 22Q1 19 13 16Q12 5 18 0L21 6Q26-5 37-8Q36-3 43 7L48 0Q52 4 51 16Q64 18 63 22Q56 25 32 22Q8 25 1 22"
          />
        ) : (
          <path fill="#fa9da2" d="M15 20Q11 10 21 5Q19 11 23 16ZM49 20Q53 10 43 5Q45 11 41 16Z" />
        )}
        <path d="M26 23Q20 18 29 8Q28 13 37 16L38 13Q44 21 34 24" fill={fur} />
        {[22, 42].map((x) => (
          <g key={x}>
            <ellipse cx={x} cy="33" rx="2.6" ry="4.3" fill={ink} />
            <ellipse cx={x} cy="41" rx="4" ry="1.8" fill="#ff9aab" />
            <circle cx={x} cy="33" r="9" stroke={a.glassesColor} strokeWidth="2" fill="none" />
          </g>
        ))}
        <path d="M30 33h4" stroke={a.glassesColor} strokeWidth="2" />
        <path d="M28 40q2 3 4 0q2 3 4 0" fill="none" stroke={ink} strokeWidth="1.5" strokeLinecap="round" />
      </g>
    </svg>
  );
}

import type { AvatarOverlay } from "./manifest.js";

const star = "M24 1C26 18 29 21 46 24C29 27 26 30 24 47C21 30 18 27 2 24C18 21 21 18 24 1Z";
const heart = "M24 43C17 36 3 27 3 15C3 4 16 0 24 11C32 0 45 4 45 15C45 27 31 36 24 43Z";

function Artwork({ overlay }: { overlay: AvatarOverlay }) {
  switch (overlay) {
    case "sparkles":
      return <g fill="#ffe378">
        <path d={star} transform="translate(12 9) scale(.8)" />
        <path d={star} transform="translate(-3 26) scale(.46)" />
        <path d={star} transform="translate(1 -2) scale(.37)" />
      </g>;
    case "anger-vein":
      return <path fill="none" stroke="#fa4759" strokeWidth="4"
        d="M5 17Q17 18 17 5M30 4Q29 16 43 17M43 30Q30 29 30 43M17 43Q18 30 5 30" />;
    case "hearts":
      return <g fill="#ff688b">
        <path d={heart} transform="translate(5 3) rotate(14 24 24) scale(.85)" />
        <path d={heart} fill="#ffacc4" transform="translate(-3 28) rotate(-18 10 10) scale(.46)" />
        <path d="M15 14q2-4 6-3" fill="none" strokeLinecap="round" />
      </g>;
    case "sweatdrop":
    case "tear":
      return <g fill="#76d2ff" transform={overlay === "sweatdrop" ? "rotate(-18 24 24)" : undefined}>
        <path d="M24 2C22 9 10 20 10 30A14 14 0 0 0 38 30C38 20 26 9 24 2Z" />
        <path d="M16 29Q16 35 22 37" fill="none" />
      </g>;
    case "lightbulb":
      return <g>
        <path fill="#ffdb54" d="M18 36C18 29 10 28 10 19A14 14 0 1 1 38 19C38 28 30 29 30 36Z" />
        <path d="M22 34L19 21L24 24L29 21L26 34M19 40H29M22 45H26M2 17L5 18M6 4L9 7M39 7L42 4M43 18L46 17"
          fill="none" />
      </g>;
    case "impact-shadow":
      return <g stroke="none" fill="#201b46">
        {Array.from({ length: 18 }, (_, index) => (
          <path key={index} d={`M${index * 3 - 2} 0h2l-1 ${14 + (index * 13) % 29}Z`} />
        ))}
      </g>;
  }
}

export function AvatarOverlays({ overlay }: { overlay: AvatarOverlay }) {
  return (
    <svg aria-hidden="true" className="avatar-overlay" data-overlay={overlay} viewBox="0 0 48 48"
      preserveAspectRatio={overlay === "impact-shadow" ? "none" : undefined}
      stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <Artwork overlay={overlay} />
    </svg>
  );
}

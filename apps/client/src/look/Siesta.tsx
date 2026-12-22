import type { ReactNode } from "react";
import { Doll, type DollId } from "./cast.js";

/** Nothing to show: the bot naps until something arrives. */
export function Siesta({ doll, tint, title, children, action }: {
  doll: DollId; tint?: string | undefined; title: string; children?: ReactNode; action?: ReactNode;
}) {
  return (
    <div className="siesta">
      <span className="siesta-bed">
        <Doll id={doll} mood="sleep" size={92} tint={tint} />
        <i aria-hidden="true">z</i><i aria-hidden="true">z</i><i aria-hidden="true">z</i>
      </span>
      <b>{title}</b>
      {children && <small>{children}</small>}
      {action}
    </div>
  );
}

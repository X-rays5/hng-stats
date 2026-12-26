import * as React from "react";
import { cn } from "@/lib/utils";

type TagTone = "solid" | "muted" | "live" | "skirmish" | "fun" | "unfun";

const TONE_CLASS: Record<TagTone, string> = {
  solid: "brut-tag",
  muted: "brut-tag-muted",
  live: "brut-tag-live",
  skirmish: "brut-tag-skirmish",
  fun: "brut-tag-fun",
  unfun: "brut-tag-unfun",
};

export interface TagProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: TagTone;
}

/** Small uppercase status/label tag shared across map, modal, and views. */
export function Tag({ tone = "muted", className, ...props }: TagProps) {
  return <span className={cn(TONE_CLASS[tone], className)} {...props} />;
}

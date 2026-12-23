import { Check } from "lucide-react";
import { SuccessCheck } from "@/components/motion/success-check";
import { cn } from "@/lib/utils";

/**
 * The round tick at the start of something due. Pressed, it fills and its check draws itself;
 * `still` is for a list of things already done, where fifty checks drawing at once is noise.
 */
export function DoneCircle({
  done = false,
  still = false,
  className,
  ...props
}: { done?: boolean; still?: boolean } & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      title="Mark done"
      className={cn(
        "tap-target group/check relative flex size-6 shrink-0 items-center justify-center rounded-full border-[1.5px] outline-none transition-colors duration-fast focus-visible:ring-3 focus-visible:ring-ring/50",
        done
          ? "border-primary bg-primary"
          : "border-muted-foreground/70 text-primary hover:border-primary hover:bg-primary/10 focus-visible:border-primary",
        className
      )}
      {...props}
    >
      {done && still ? (
        <Check aria-hidden strokeWidth={3} className="size-3.5 text-primary-foreground" />
      ) : done ? (
        <SuccessCheck color="var(--primary-foreground)" className="size-3.5" />
      ) : (
        <Check
          aria-hidden
          strokeWidth={2.5}
          className="size-3.5 opacity-0 transition-opacity duration-fast group-hover/check:opacity-100 group-focus-visible/check:opacity-100"
        />
      )}
    </button>
  );
}

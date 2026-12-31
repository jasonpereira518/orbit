"use client"

import { Popover as PopoverPrimitive } from "@base-ui/react/popover"

import { cn } from "@/lib/utils"

/** Whether a popover is closing because a pop-up message was pressed or focused. */
function wentToToast({ reason, event }: PopoverPrimitive.Root.ChangeEventDetails) {
  const to =
    reason === "outside-press" ? event.target : reason === "focus-out" ? (event as FocusEvent).relatedTarget : null
  return to instanceof Element && to.closest("[data-sonner-toaster]") !== null
}

function Popover({ onOpenChange, ...props }: PopoverPrimitive.Root.Props) {
  return (
    <PopoverPrimitive.Root
      data-slot="popover"
      onOpenChange={(open, details) => {
        // Try again on a failed save must not lose what is still being typed here. Dialogs and
        // sheets need no such rule: only a press on their own backdrop closes them.
        if (!open && wentToToast(details)) details.cancel()
        else onOpenChange?.(open, details)
      }}
      {...props}
    />
  )
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverContent({
  className,
  align = "end",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 6,
  anchor,
  collisionAvoidance,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<
    PopoverPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset" | "anchor" | "collisionAvoidance"
  >) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        className="isolate z-50 outline-none"
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        anchor={anchor}
        collisionAvoidance={collisionAvoidance}
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={cn(
            // Never taller than the room Base UI measured beside the trigger: a form in a
            // popover (New reminder) ran off the bottom of a 640px phone with no way to scroll.
            "z-50 max-h-(--available-height) w-72 origin-(--transform-origin) overflow-y-auto overscroll-contain rounded-lg bg-popover p-3 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none",
            "duration-fast ease-out data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95",
            "data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            "data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2",
            "data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2",
            className
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  )
}

export { Popover, PopoverTrigger, PopoverContent }

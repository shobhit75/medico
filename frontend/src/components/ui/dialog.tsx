import type { ComponentProps } from "react";
import { Dialog as Base } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export const Dialog = Base.Root;

export function DialogContent({ className, children, ...props }: Base.Popup.Props) {
  return (
    <Base.Portal>
      <Base.Backdrop className="fixed inset-0 z-50 bg-black/40" />
      <Base.Popup
        className={cn("fixed top-1/2 left-1/2 z-50 grid max-h-[90svh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-xl border bg-popover p-5 text-popover-foreground shadow-lg", className)}
        {...props}
      >
        {children}
        <Base.Close className="absolute top-3 right-3" aria-label="Close">
          <XIcon className="size-4" />
        </Base.Close>
      </Base.Popup>
    </Base.Portal>
  );
}
export function DialogHeader({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-col gap-1", className)} {...props} />;
}
export function DialogFooter({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex justify-end gap-2", className)} {...props} />;
}
export function DialogTitle({ className, ...props }: Base.Title.Props) {
  return <Base.Title className={cn("font-heading text-lg font-medium", className)} {...props} />;
}
export function DialogDescription({ className, ...props }: Base.Description.Props) {
  return <Base.Description className={cn("text-sm text-muted-foreground", className)} {...props} />;
}

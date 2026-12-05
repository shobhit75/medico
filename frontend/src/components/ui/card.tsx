import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Card({ className, size = "default", ...props }: ComponentProps<"div"> & { size?: "default" | "sm" }) {
  return <div data-size={size} className={cn("data-[size=sm]:gap-3 data-[size=sm]:py-3 flex flex-col gap-4 rounded-xl border bg-card py-4 text-card-foreground", className)} {...props} />;
}
export function CardHeader({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-col gap-1 px-4", className)} {...props} />;
}
export function CardTitle({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("font-heading font-medium leading-snug", className)} {...props} />;
}
export function CardDescription({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("text-sm text-muted-foreground", className)} {...props} />;
}
export function CardContent({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("px-4", className)} {...props} />;
}

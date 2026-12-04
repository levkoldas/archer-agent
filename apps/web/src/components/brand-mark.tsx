import Image from "next/image";
import archerMark from "@/assets/brand/archer-mark.png";
import archerWordmark from "@/assets/brand/archer-wordmark.jpg";
import { cn } from "@/lib/utils";

export const PRODUCT_NAME = "Archer Agent";

export function BrandMark({
  className,
  eager = false,
}: Readonly<{
  className?: string;
  eager?: boolean;
}>) {
  return (
    <span className={cn("brand-mark", className)} aria-hidden style={{ position: "relative" }}>
      <Image
        src={archerMark}
        alt=""
        fill
        sizes="64px"
        className="brand-mark-image"
        loading={eager ? "eager" : undefined}
      />
    </span>
  );
}

export function BrandWordmark({
  className,
  eager = false,
}: Readonly<{
  className?: string;
  eager?: boolean;
}>) {
  return (
    <Image
      src={archerWordmark}
      alt=""
      sizes="210px"
      className={cn("brand-wordmark", className)}
      loading={eager ? "eager" : undefined}
    />
  );
}

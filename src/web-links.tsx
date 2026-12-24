import type { ReactNode } from "react";
import { useOpenWebLink } from "./browser-pane";
import { splitWebLinks, webUrl } from "./web-url";

export function WebLink({
  href,
  children,
}: {
  href?: string;
  children?: ReactNode;
}) {
  const open = useOpenWebLink();
  const url = href && webUrl(href);
  if (!url) return <>{children}</>;
  return (
    <button
      type="button"
      className="url textlink"
      title={url}
      onClick={() => open(url)}
    >
      {children || url}
    </button>
  );
}

export function PlainLinks({ body }: { body: string }) {
  return splitWebLinks(body).map((part, i) =>
    typeof part === "string" ? (
      part
    ) : (
      <WebLink key={i} href={part.url}>
        {part.label}
      </WebLink>
    ),
  );
}

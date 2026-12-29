import { uiText } from "./language";
import React, { useEffect, useState } from "react";
import { Image as ImageIcon, RefreshCw } from "lucide-react";
import { api, type Attachment, type Picture } from "./core";
import { storedPictures, type StoredAttachments } from "./stored-attachments";

type Props = {
  mid: number;
  count: number;
  onPreview: (preview: { pictures: Picture[]; files: Attachment[] }) => void;
};

// Keep image data local to the mounted message, not in the entire chat history.
export const MessagePictures = React.memo(function MessagePictures({
  mid,
  count,
  onPreview,
}: Props) {
  const [pictures, setPictures] = useState<(Picture | null)[]>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [row] = await api<StoredAttachments[]>("attachments", { mid });
        if (!active) return;
        setPictures(storedPictures(row?.images).slots);
      } catch {
        if (active) setPictures([]);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [mid, count, attempt]);

  return (
    <div
      className="messagePictures"
      role="group"
      aria-label={uiText("消息图片")}
      aria-busy={!pictures}
    >
      {Array.from({ length: count }, (_, index) => {
        const picture = pictures?.[index];
        const name = picture?.name || uiText("图片 {0}", index + 1);
        if (!pictures) {
          return (
            <span className="messageThumb" key={index} aria-hidden="true">
              <ImageIcon />
            </span>
          );
        }
        if (!picture?.data || !picture.mediaType) {
          return (
            <button
              key={index}
              type="button"
              className="messageThumb retryThumb"
              title={uiText("图片加载失败，点击重试")}
              aria-label={uiText("重新加载{0}", name)}
              onClick={() => {
                setPictures(undefined);
                setAttempt((value) => value + 1);
              }}
            >
              <RefreshCw /> {uiText("重试")}
            </button>
          );
        }
        return (
          <button
            key={index}
            type="button"
            className="messageThumb"
            title={name}
            aria-label={uiText("查看大图：{0}", name)}
            onClick={() => onPreview({ pictures: [picture], files: [] })}
          >
            <img
              src={`data:${picture.mediaType};base64,${picture.data}`}
              alt={name}
              loading="lazy"
              decoding="async"
              onError={() =>
                setPictures((items) =>
                  items?.map((item, i) => (i === index ? null : item)),
                )
              }
            />
          </button>
        );
      })}
    </div>
  );
});

"use client";

// The composer frame both screens share: the box, the auto-growing field, the bar under
// it, the send/stop button, and the drop target. What the buttons do is the caller's.
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { PaperclipIcon, SendIcon, StopIcon } from "../ui/icons";
import { IconButton } from "../ui/controls";

export interface AttachedImage {
  id: string;
  dataUrl: string;
  mediaType: string;
}

export function ComposerFrame({
  value,
  onChange,
  onSubmit,
  onStop,
  onSteer,
  onFollowUp,
  busy,
  canSend,
  placeholder,
  left,
  right,
  attachments,
  onAttach,
  onRemoveAttachment,
  inputRef,
  footer,
  onInterceptKey,
  onCaret,
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  /** While a run is in flight: deliver this text into it instead of queueing behind it. */
  onSteer?: () => void;
  /** While a run is in flight: queue this text for after the agent finishes. */
  onFollowUp?: () => void;
  busy?: boolean;
  canSend: boolean;
  placeholder: string;
  left?: ReactNode;
  right?: ReactNode;
  attachments?: AttachedImage[];
  onAttach?: (files: File[]) => void;
  onRemoveAttachment?: (id: string) => void;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  footer?: ReactNode;
  /** Runs before the frame's own keys; return true when the caller consumed the key. */
  onInterceptKey?: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** Where the caret is, after every change: a `@`/`/` menu needs it. */
  onCaret?: (caret: number) => void;
}) {
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const field = inputRef ?? ownRef;
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);

  // Grow with the text, up to the CSS max-height (40vh).
  useEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = "auto";
    // A hidden field measures 0; leaving the height alone beats collapsing it.
    if (node.scrollHeight === 0) return;
    node.style.height = `${Math.min(node.scrollHeight, Math.round(window.innerHeight * 0.4))}px`;
  }, [value, field]);

  const takeFiles = useCallback(
    (files: FileList | File[] | null) => {
      if (!files || !onAttach) return;
      const images = [...files].filter((file) => file.type.startsWith("image/"));
      if (images.length > 0) onAttach(images);
    },
    [onAttach],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (onInterceptKey?.(event)) {
      event.preventDefault();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      // While a run is in flight the two queues are the choice: Enter steers it (as pi's
      // TUI does), Alt+Enter queues behind it.
      if (busy && onSteer && onFollowUp && canSend) {
        if (event.altKey) onFollowUp();
        else onSteer();
        return;
      }
      // A run in progress queues the text instead of refusing it: the caller decides.
      if (canSend) onSubmit();
      return;
    }
    // Esc stops a run, as it does in pi's TUI.
    if (event.key === "Escape" && busy && onStop) {
      event.preventDefault();
      onStop();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = event.clipboardData?.files;
    if (files && files.length > 0) takeFiles(files);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    takeFiles(event.dataTransfer?.files ?? null);
  };

  return (
    <div
      className="s-composer"
      data-drag={dragOver ? "true" : undefined}
      onDragOver={(event) => {
        event.preventDefault();
        if (onAttach) setDragOver(true);
      }}
      onDragLeave={(event) => {
        // Crossing a child of the frame is not leaving it.
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDragOver(false);
      }}
      onDrop={onDrop}
    >
      {attachments && attachments.length > 0 && (
        <div className="s-attach-list">
          {attachments.map((image) => (
            <div key={image.id} className="s-attach">
              {/* eslint-disable-next-line @next/next/no-img-element -- a data URL preview of a local paste */}
              <img src={image.dataUrl} alt="附件预览" />
              {onRemoveAttachment && (
                <button type="button" className="s-attach-remove" aria-label="移除附件" onClick={() => onRemoveAttachment(image.id)}>
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <textarea
        ref={field}
        className="s-composer-input"
        value={value}
        rows={1}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
          onChange(event.target.value);
          onCaret?.(event.target.selectionStart ?? event.target.value.length);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => onCaret?.(event.currentTarget.selectionStart ?? 0)}
        onSelect={(event) => onCaret?.(event.currentTarget.selectionStart ?? 0)}
        onClick={(event) => onCaret?.(event.currentTarget.selectionStart ?? 0)}
        onPaste={(event) => onPaste(event)}
      />

      <div className="s-composer-bar">
        {onAttach && (
          <>
            <IconButton label="添加图片" onClick={() => fileInput.current?.click()}>
              <PaperclipIcon size={15} />
            </IconButton>
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(event) => {
                takeFiles(event.target.files);
                event.target.value = "";
              }}
            />
          </>
        )}
        {left}
        <span className="s-spacer" />
        {right}
        {/* While a run streams, the two ways to hand this text over are the choice. */}
        {busy && onSteer && onFollowUp && (
          <>
            <button
              type="button"
              className="s-queue-btn"
              data-role="composer-steer"
              data-kind="steer"
              disabled={!canSend}
              title="在当前回复及其工具调用完成后送达（点“停止”可中断）"
              onClick={onSteer}
            >
              → 引导
            </button>
            <button
              type="button"
              className="s-queue-btn"
              data-role="composer-follow-up"
              data-kind="follow-up"
              disabled={!canSend}
              title="在 Agent 完成后排队此消息"
              onClick={onFollowUp}
            >
              ↑ 后续消息
            </button>
          </>
        )}
        {busy && onStop ? (
          <button type="button" className="s-send" data-stop="true" onClick={onStop} title="停止（Esc）" aria-label="停止">
            <StopIcon size={13} />
          </button>
        ) : (
          <button type="button" className="s-send" onClick={onSubmit} disabled={!canSend} title="发送（Enter）" aria-label="发送">
            <SendIcon size={14} />
          </button>
        )}
      </div>
      {footer}
    </div>
  );
}

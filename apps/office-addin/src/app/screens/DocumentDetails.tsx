import { useEffect, useState } from "react";

import {
  getItemSections,
  getItemVersions,
  type DetailSection,
  type ItemVersion,
} from "../api/items";
import { logIssue } from "../log";
import { Icon } from "../ui/icons";
import { usePaged } from "../ui/Pager";
import { DoneTiles, Notice } from "./SaveParts";
import type { Outcome } from "./SaveScreen";

// After saving: "Archive Success" with the full folder path under it, then the saved document's details exactly as V6's
// Document Details shows them: EZOFIS's own sections, labels, order and values (`GET …/items/{id}/workspace`), none
// named or ordered here. Then the version history when EZOFIS has versions. The actions (Open, Start workflow, Link to
// workflow and the link to archive it again) are pinned to the bottom of the pane: scrollbars are hidden, so they must never sit below the fold.

interface FileHistory {
  itemId: string;
  name: string;
  versions: ItemVersion[];
}

interface Props {
  outcome: Outcome;
  retrying: string | null;
  onRetry: (key: string) => void;
  onOpen: () => void;
  onStart: () => void;
  onLink: () => void;
  /** The link that archives the same item again; the repository picker opens first. */
  saveAgainLabel: string;
  onAnotherFolder: () => void;
}

/** dd-MM-yyyy HH:mm in the user's time zone (V6's date format). */
export function dateTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function DocumentDetails({
  outcome,
  retrying,
  onRetry,
  onOpen,
  onStart,
  onLink,
  saveAgainLabel,
  onAnotherFolder,
}: Props) {
  // Primary first (the email), then the others in the order they were uploaded.
  const files = [...outcome.saved].sort(
    (a, b) => Number(b.primary) - Number(a.primary),
  );
  const main = files[0];
  const [sections, setSections] = useState<DetailSection[] | null>(null);
  const [histories, setHistories] = useState<FileHistory[]>([]);
  const [failed, setFailed] = useState(false);
  const savedKey = files.map((f) => f.itemId).join("|");

  useEffect(() => {
    if (!main || !outcome.repositoryId) return;
    let alive = true;
    const repo = outcome.repositoryId;
    setSections(null);
    setFailed(false);
    getItemSections(repo, main.itemId)
      .then((list) => alive && setSections(list))
      .catch((e: unknown) => {
        logIssue("Save", "Could not load the saved document's details", e);
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [outcome.repositoryId, main?.itemId]);

  // The version history of every uploaded file, not only the first.
  useEffect(() => {
    if (!outcome.repositoryId || files.length === 0) return;
    let alive = true;
    const repo = outcome.repositoryId;
    void Promise.all(
      files.map(async (f) => ({
        itemId: f.itemId,
        name: f.name,
        versions: await getItemVersions(repo, f.itemId).catch((e: unknown) => {
          logIssue("Save", `Version history is not available for ${f.name}`, e);
          return [] as ItemVersion[];
        }),
      })),
    ).then((list) => alive && setHistories(list));
    return () => {
      alive = false;
    };
  }, [outcome.repositoryId, savedKey]);

  // A file whose history EZOFIS could not give still shows, as the version just uploaded.
  const groups = files.map((f) => {
    const found = histories.find((h) => h.itemId === f.itemId)?.versions ?? [];
    const versions = found.length
      ? [...found].reverse()
      : [
          {
            id: f.itemId,
            fileName: f.name,
            versionNumber: Math.max(f.version, 1),
            createdAt: null,
            createdBy: null,
          },
        ];
    return { itemId: f.itemId, name: f.name, versions };
  });
  const history = usePaged(groups, 4);

  return (
    <>
      <div className="pbody docd" style={{ paddingBottom: 16 }}>
        <div className="docd-head">
          <span className="done-check">
            <Icon name="check" size={18} stroke={2.6} />
          </span>
          <div>
            <h2>Archive Success</h2>
            <p className="docd-path">
              {outcome.folder || outcome.repositoryName}
            </p>
          </div>
        </div>

        {outcome.failed.length > 0 && (
          <div className="done-warn">
            <Notice alert>
              {outcome.failed.length === 1
                ? "1 file was not uploaded."
                : `${outcome.failed.length} files were not uploaded.`}{" "}
              Use Retry next to it to upload it again.
            </Notice>
          </div>
        )}

        {outcome.failed.length > 0 && (
          <section className="docd-card" aria-label="Not uploaded">
            {outcome.failed.map((f) => (
              <div key={f.key} className="done-item failed">
                <Icon name="info" size={15} />
                <span className="dname">
                  {f.name}: not uploaded. {f.error}
                </span>
                <button
                  className="retry1"
                  disabled={retrying === f.key}
                  onClick={() => onRetry(f.key)}
                >
                  {retrying === f.key ? "Uploading…" : "Retry"}
                </button>
              </div>
            ))}
          </section>
        )}

        {sections === null && !failed && (
          <p className="meta docd-wait">Loading the document details…</p>
        )}
        {failed && (
          <Notice>
            EZOFIS couldn&apos;t send the document details just now. Open the
            document in EZOFIS to see them.
          </Notice>
        )}
        {sections?.map((section) => (
          <section
            key={section.key}
            className="docd-card"
            aria-label={section.title}
          >
            <h3>{section.title}</h3>
            {section.rows.map((row, i) => (
              <div key={`${row.label}-${i}`} className="kv">
                <span>{row.label}</span>
                <span>{row.value}</span>
              </div>
            ))}
          </section>
        ))}

        {history.shown.length > 0 && (
          <section className="docd-card" aria-label="Version history">
            <h3>Version history</h3>
            {history.shown.map((file) => (
              <div key={file.itemId} className="docd-hist">
                {groups.length > 1 && (
                  <div className="docd-name">{file.name}</div>
                )}
                {file.versions.map((v) => (
                  <div
                    key={v.id}
                    className={
                      v.id === file.itemId ? "docd-ver current" : "docd-ver"
                    }
                  >
                    <span className="pill">v{v.versionNumber}</span>
                    <span className="docd-ver-body">
                      {(groups.length === 1 || v.fileName !== file.name) && (
                        <span className="docd-name">{v.fileName}</span>
                      )}
                      <span className="meta">
                        {[dateTime(v.createdAt), v.createdBy]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    {v.id === file.itemId && (
                      <span className="pill ok">This one</span>
                    )}
                  </div>
                ))}
              </div>
            ))}
            {history.pager}
          </section>
        )}
      </div>
      {/* Pinned to the bottom of the pane, so the actions are always in view however long the details are. */}
      <div className="pfoot docd-foot">
        <DoneTiles onOpen={onOpen} onStart={onStart} onLink={onLink} />
        <p className="again">
          <button className="clr" onClick={onAnotherFolder}>
            {saveAgainLabel}
          </button>
        </p>
      </div>
    </>
  );
}

import RenamableList from "./RenamableList"

function formatLength(seconds) {
    if (!seconds) return "--:--"

    const mins = Math.floor(seconds / 60)
    const secs = Math.floor(seconds % 60)

    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
}

const SOURCE_ICONS = { youtube: "▶", soundcloud: "☁", folder: "♫" }

function HistoryPanel({ history, activeTrackId, queue, shuffle, onToggleShuffle, onSelect, onToggleQueue, onRename, onRemove }) {
    return (
        <section className="history-panel">
            <div className="history-content">
                <p className="history-hint">
                    click to play · ⤵ play next · double-click to rename
                    <button
                        className={`history-shuffle ${shuffle ? "history-shuffle-on" : ""}`}
                        title={shuffle ? "shuffle is on: click to go back to load order" : "shuffle history (new folders load shuffled too)"}
                        onClick={onToggleShuffle}
                    >
                        ⤮ shuffle
                    </button>
                </p>

                {history.length === 0 ? (
                    <p className="history-empty">
                        no tracks yet ♡
                    </p>
                ) : (
                    <RenamableList
                        items={history}
                        activeId={activeTrackId}
                        renderIcon={(track) => SOURCE_ICONS[track.source] || "♪"}
                        renderDetail={(track) => {
                            const position = queue.indexOf(track.id)

                            if (position < 0) return formatLength(track.duration)

                            return (
                                <span className="history-detail-queued">
                                    {position === 0 ? "next" : `next ${position + 1}`}
                                </span>
                            )
                        }}
                        renderActions={(track) => {
                            const queued = queue.includes(track.id)

                            return (
                                <button
                                    className={`history-queue ${queued ? "history-queue-on" : ""}`}
                                    title={queued ? "remove from up next" : "play next"}
                                    onClick={(event) => {
                                        event.stopPropagation()
                                        onToggleQueue(track.id)
                                    }}
                                >
                                    ⤵
                                </button>
                            )
                        }}
                        onSelect={onSelect}
                        onRename={onRename}
                        onRemove={onRemove}
                        removeTitle="remove from history"
                    />
                )}
            </div>
        </section>
    )
}

export default HistoryPanel

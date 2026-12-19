/**
 * The most stars the constellation draws in one view.
 *
 * Above it the chart draws the people who matter most — pinned first, then by stored
 * closeness, then by how recently you were in touch — and says so; the summary still counts
 * everyone. At ~480 bytes a contact on the wire this keeps the heaviest payload near 2.5 MB,
 * and it keeps a chart a phone can lay out and draw. Networks under it see no change.
 *
 * A plain constant in its own module so the header's scope toggle (a client component) can
 * word its label from the same number the loader caps at.
 */
export const GRAPH_DRAW_MAX = 5_000;

// A request of op `sla` of casedesk.nvim's fixture (TESTS/fixtures/web-sla/requests.json, invented cases) as the door
// of this repository takes it (`sla`): each sidecar and stream a blob, as sla.html reads them from a case folder.

/** `{ params, blobs }` of the door's `sla` for a fixture request. */
export function slaDoor(request) {
  const blobs = [];
  const cases = (request.cases ?? []).map((c) => {
    const out = { id: c.id };
    if (c.sidecar !== undefined) out.sidecar = blobs.push(typeof c.sidecar === 'string' ? c.sidecar : JSON.stringify(c.sidecar));
    if (c.stream_text !== undefined) out.stream = blobs.push(c.stream_text);
    return out;
  });
  const { op: _op, cases: _cases, ...rest } = request;
  return { params: { ...rest, cases }, blobs };
}

/** The files of a case tree of the fixture's cases below `<open>/`: the sidecar and the stream as Research/01_ActivityStream.md. */
export function slaTree(request, open = 'Open') {
  const tree = {};
  for (const c of request.cases ?? []) {
    if (c.sidecar !== undefined) tree[`${open}/${c.id}/.case.json`] = typeof c.sidecar === 'string' ? c.sidecar : JSON.stringify(c.sidecar);
    else tree[`${open}/${c.id}/notes.md`] = 'no sidecar';
    if (c.stream_text !== undefined) tree[`${open}/${c.id}/Research/01_ActivityStream.md`] = c.stream_text;
  }
  return tree;
}

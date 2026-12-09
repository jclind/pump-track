// A small in-memory Firestore for the tracker tests: documents keyed by
// path, queries that understand where('==' / '>='), increment(), and batches
// that record their size. A batch's writes show in docs as soon as it
// commits, the way the local cache shows them, even while the commit stays
// open (state.openAfter).
export const createFakeFirestore = () => {
  type Data = Record<string, unknown>;
  const docs = new Map<string, Data>();
  const batchSizes: number[] = [];
  const state = {
    failCommit: false,
    // Commits after this many stay open, as they do offline. Their writes
    // still show in docs, the way the local cache shows them.
    openAfter: null as number | null,
    commits: 0,
    countFails: false,
  };
  const openCommits: { resolve: () => void; reject: (e: Error) => void }[] = [];

  type Inc = { __increment: number };
  const isInc = (v: unknown): v is Inc =>
    typeof v === "object" && v !== null && "__increment" in v;
  // set with merge: nested maps merge, increment() adds to the old number.
  const mergeInto = (prev: Data, data: Data): Data => {
    const out: Data = { ...prev };
    Object.entries(data).forEach(([key, value]) => {
      if (isInc(value)) {
        out[key] = ((prev[key] as number) || 0) + value.__increment;
      } else if (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value)
      ) {
        out[key] = mergeInto((prev[key] as Data) || {}, value as Data);
      } else {
        out[key] = value;
      }
    });
    return out;
  };

  type Ref = { path: string };
  type Constraint = {
    kind: string;
    field?: string;
    op?: string;
    value?: unknown;
  };
  type Query = Ref & { constraints: Constraint[] };

  const snapshot = (path: string) => ({
    id: path.split("/").pop(),
    ref: { path },
    exists: () => docs.has(path),
    data: () => (docs.has(path) ? { ...docs.get(path) } : undefined),
  });

  const runQuery = (q: Query) => {
    const prefix = q.path + "/";
    const matches = [...docs.keys()]
      .filter(
        (path) =>
          path.startsWith(prefix) && !path.slice(prefix.length).includes("/"),
      )
      .filter((path) =>
        (q.constraints || []).every((c) => {
          if (c.kind !== "where") return true;
          const value = docs.get(path)![c.field!];
          if (c.op === "==") return value === c.value;
          if (c.op === ">=") return (value as number) >= (c.value as number);
          return true;
        }),
      )
      .map(snapshot);
    return {
      docs: matches,
      size: matches.length,
      forEach: (fn: (d: ReturnType<typeof snapshot>) => void) =>
        matches.forEach(fn),
    };
  };

  const setDoc = async (ref: Ref, data: Data, opts?: { merge?: boolean }) => {
    const prev = opts?.merge ? docs.get(ref.path) || {} : {};
    docs.set(ref.path, mergeInto(prev, data));
  };
  const updateDoc = async (ref: Ref, data: Data) => {
    if (!docs.has(ref.path))
      throw new Error(`No document to update: ${ref.path}`);
    docs.set(ref.path, { ...docs.get(ref.path), ...data });
  };

  return {
    docs,
    batchSizes,
    state,
    openCommits,
    module: {
      increment: (n: number) => ({ __increment: n }),
      collection: (parent: Ref, name: string) => ({
        path: `${parent.path}/${name}`,
        constraints: [],
      }),
      doc: (parent: Ref | object, ...segments: string[]) => {
        const base = (parent as Ref).path ? `${(parent as Ref).path}/` : "";
        return { path: base + segments.join("/") };
      },
      query: (base: Query, ...constraints: Constraint[]) => ({
        path: base.path,
        constraints: [...(base.constraints || []), ...constraints],
      }),
      where: (field: string, op: string, value: unknown) => ({
        kind: "where",
        field,
        op,
        value,
      }),
      orderBy: () => ({ kind: "orderBy" }),
      limit: () => ({ kind: "limit" }),
      startAfter: () => ({ kind: "startAfter" }),
      getDoc: async (ref: Ref) => snapshot(ref.path),
      getDocs: async (q: Query) => runQuery(q),
      // Counts need the server, so they fail offline.
      getCountFromServer: async (q: Query) => {
        if (state.countFails) throw new Error("unavailable");
        return { data: () => ({ count: runQuery(q).size }) };
      },
      setDoc,
      updateDoc,
      deleteDoc: async (ref: Ref) => {
        docs.delete(ref.path);
      },
      writeBatch: () => {
        const ops: (() => void)[] = [];
        return {
          set: (ref: Ref, data: Data, opts?: { merge?: boolean }) =>
            ops.push(() =>
              docs.set(
                ref.path,
                mergeInto(opts?.merge ? docs.get(ref.path) || {} : {}, data),
              ),
            ),
          update: (ref: Ref, data: Data) =>
            ops.push(() => {
              if (!docs.has(ref.path))
                throw new Error(`No document: ${ref.path}`);
              docs.set(ref.path, mergeInto(docs.get(ref.path)!, data));
            }),
          delete: (ref: Ref) => ops.push(() => docs.delete(ref.path)),
          commit: () => {
            if (state.failCommit)
              return Promise.reject(new Error("permission-denied"));
            batchSizes.push(ops.length);
            ops.forEach((op) => op());
            state.commits += 1;
            if (state.openAfter !== null && state.commits > state.openAfter) {
              return new Promise<void>((resolve, reject) =>
                openCommits.push({ resolve, reject }),
              );
            }
            return Promise.resolve();
          },
        };
      },
      runTransaction: async (_db: unknown, fn: (t: unknown) => Promise<void>) =>
        fn({
          get: async (ref: Ref) => snapshot(ref.path),
          set: (ref: Ref, data: Data) => setDoc(ref, data),
          update: (ref: Ref, data: Data) => updateDoc(ref, data),
        }),
    },
  };
};

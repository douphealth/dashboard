import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  getCoordinationState,
  getDeploymentHealth,
  getIndexEngineEvidence,
  getLaunchpadStatus,
} from "@/lib/controlRoom.functions";
import { onPrivateSnapshotsCleared, readSnapshot, writeSnapshot } from "@/lib/snapshotCache";
import type {
  CoordinationState,
  DeploymentHealth,
  IndexEngineEvidence,
  LaunchpadStatus,
} from "@/lib/controlRoom/types";

/** Device-only last-good copies (wiped on owner Lock, never synced or exported). */
const KEYS = {
  launchpad: "private:control-room-launchpad-v1",
  deployments: "private:control-room-deployments-v1",
  evidence: "private:control-room-index-engine-v1",
  coordination: "private:control-room-coordination-v1",
} as const;

export interface Slot<T> {
  data: T | null;
  /** The data shown is a saved copy from this time (ms), not this session's read. */
  savedAt: number | null;
  loading: boolean;
  error: string | null;
}

const empty = <T>(): Slot<T> => ({ data: null, savedAt: null, loading: false, error: null });

export function isAccessError(message: string | null): boolean {
  return Boolean(
    message && /access|passcode|not_configured|unauthori|forbidden|sign in/i.test(message),
  );
}

export function useControlRoom() {
  const fns = {
    launchpad: useServerFn(getLaunchpadStatus),
    deployments: useServerFn(getDeploymentHealth),
    evidence: useServerFn(getIndexEngineEvidence),
    coordination: useServerFn(getCoordinationState),
  };
  const [launchpad, setLaunchpad] = useState<Slot<LaunchpadStatus>>(empty);
  const [deployments, setDeployments] = useState<Slot<DeploymentHealth>>(empty);
  const [evidence, setEvidence] = useState<Slot<IndexEngineEvidence>>(empty);
  const [coordination, setCoordination] = useState<Slot<CoordinationState>>(empty);
  const fnsRef = useRef(fns);
  fnsRef.current = fns;

  const loadOne = useCallback(
    async <T>(
      key: keyof typeof KEYS,
      set: React.Dispatch<React.SetStateAction<Slot<T>>>,
      call: (opts: { data: { force?: boolean } }) => Promise<T>,
      force: boolean,
    ) => {
      set((s) => ({ ...s, loading: true, error: null }));
      try {
        const value = await call({ data: { force } });
        set({ data: value, savedAt: null, loading: false, error: null });
        void writeSnapshot(KEYS[key], value);
      } catch (e) {
        set((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) }));
      }
    },
    [],
  );

  const refresh = useCallback(
    (force = false) => {
      const f = fnsRef.current;
      void loadOne("launchpad", setLaunchpad, f.launchpad as never, force);
      void loadOne("deployments", setDeployments, f.deployments as never, force);
      void loadOne("evidence", setEvidence, f.evidence as never, force);
      void loadOne("coordination", setCoordination, f.coordination as never, force);
    },
    [loadOne],
  );

  useEffect(() => {
    let cancelled = false;
    // Paint the last good copy first, then read live.
    const restore = async <T>(
      key: keyof typeof KEYS,
      set: React.Dispatch<React.SetStateAction<Slot<T>>>,
    ) => {
      const snap = await readSnapshot<T>(KEYS[key]);
      if (!cancelled && snap)
        set((s) => (s.data ? s : { ...s, data: snap.value, savedAt: snap.at }));
    };
    void restore("launchpad", setLaunchpad);
    void restore("deployments", setDeployments);
    void restore("evidence", setEvidence);
    void restore("coordination", setCoordination);
    refresh(false);
    const off = onPrivateSnapshotsCleared(() => {
      setLaunchpad(empty);
      setDeployments(empty);
      setEvidence(empty);
      setCoordination(empty);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [refresh]);

  const accessDenied = [launchpad, deployments, evidence, coordination].some((s) =>
    isAccessError(s.error),
  );
  const loading = [launchpad, deployments, evidence, coordination].some((s) => s.loading);
  return { launchpad, deployments, evidence, coordination, refresh, accessDenied, loading };
}

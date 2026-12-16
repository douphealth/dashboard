import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  getCoordinationState,
  getDeploymentHealth,
  getHermesWorkspace,
  getIndexEngineEvidence,
  getLaunchpadStatus,
} from "@/lib/controlRoom.functions";
import { onPrivateSnapshotsCleared, readSnapshot, writeSnapshot } from "@/lib/snapshotCache";
import type {
  CoordinationState,
  DeploymentHealth,
  HermesWorkspace,
  IndexEngineEvidence,
  LaunchpadStatus,
} from "@/lib/controlRoom/types";

/** Device-only last-good copies (wiped on owner Lock, never synced or exported). */
const KEYS = {
  launchpad: "private:control-room-launchpad-v1",
  deployments: "private:control-room-deployments-v1",
  evidence: "private:control-room-index-engine-v1",
  coordination: "private:control-room-coordination-v1",
  hermes: "private:control-room-hermes-v1",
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

/** Only a complete Hermes read becomes the saved copy; partial and failed reads never do. */
const hermesKeep = (value: unknown) => (value as HermesWorkspace | null)?.adapter?.state === "live";

export function useControlRoom() {
  const fns = {
    launchpad: useServerFn(getLaunchpadStatus),
    deployments: useServerFn(getDeploymentHealth),
    evidence: useServerFn(getIndexEngineEvidence),
    coordination: useServerFn(getCoordinationState),
    hermes: useServerFn(getHermesWorkspace),
  };
  const [launchpad, setLaunchpad] = useState<Slot<LaunchpadStatus>>(empty);
  const [deployments, setDeployments] = useState<Slot<DeploymentHealth>>(empty);
  const [evidence, setEvidence] = useState<Slot<IndexEngineEvidence>>(empty);
  const [coordination, setCoordination] = useState<Slot<CoordinationState>>(empty);
  const [hermes, setHermes] = useState<Slot<HermesWorkspace>>(empty);
  const fnsRef = useRef(fns);
  fnsRef.current = fns;

  const loadOne = useCallback(
    async <T>(
      key: keyof typeof KEYS,
      set: React.Dispatch<React.SetStateAction<Slot<T>>>,
      call: (opts: { data: { force?: boolean } }) => Promise<T>,
      force: boolean,
      /** Whether this answer may become the saved last-good copy (an error never does). */
      keep: (value: T) => boolean = () => true,
    ) => {
      set((s) => ({ ...s, loading: true, error: null }));
      try {
        const value = await call({ data: { force } });
        set({ data: value, savedAt: null, loading: false, error: null });
        if (keep(value)) void writeSnapshot(KEYS[key], value);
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
      void loadOne("hermes", setHermes, f.hermes as never, force, hermesKeep);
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
    void restore("hermes", setHermes);
    refresh(false);
    const off = onPrivateSnapshotsCleared(() => {
      setLaunchpad(empty);
      setDeployments(empty);
      setEvidence(empty);
      setCoordination(empty);
      setHermes(empty);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [refresh]);

  const slots = [launchpad, deployments, evidence, coordination, hermes];
  const accessDenied = slots.some((s) => isAccessError(s.error));
  const loading = slots.some((s) => s.loading);
  return {
    launchpad,
    deployments,
    evidence,
    coordination,
    hermes,
    refresh,
    accessDenied,
    loading,
  };
}

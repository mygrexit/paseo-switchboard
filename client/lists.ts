import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { listsRpc, type Lists } from "../shared/rpc";

/** Paseo's projects and providers, or an error text. */
export function useLists(): { lists: Lists | null; error: string | null; refresh(): void } {
  const fetchLists = useRpc(listsRpc);
  const [lists, setLists] = useState<Lists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    fetchLists({}).then(
      (result) => {
        if (!current) return;
        setLists(result);
        setError(null);
      },
      (e: unknown) => {
        if (current) setError(e instanceof Error ? e.message : "Paseo's projects and providers could not be read");
      },
    );
    return () => {
      current = false;
    };
  }, [fetchLists, round]);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  return { lists, error, refresh };
}

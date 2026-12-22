import { useState, useRef } from "react";

export function useDictionary() {
  const [result, setResult]   = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState(null);
  const latest = useRef(0); // number of the newest lookup

  // Returns the entry, null if it was not found, or undefined if a newer lookup
  // (or reset) replaced this one while it was loading.
  async function lookup(word) {
    if (!word?.trim()) return;
    const id = ++latest.current;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res  = await fetch(`/api/dictionary?word=${encodeURIComponent(word.trim())}`);
      const data = await res.json();
      if (id !== latest.current) return undefined;
      if (!res.ok) throw new Error(data.error || "Word not found");
      setResult(data);
      return data;
    } catch (err) {
      if (id !== latest.current) return undefined;
      setError(err.message);
      return null;
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }

  function reset() {
    latest.current++;
    setLoading(false);
    setResult(null);
    setError(null);
  }

  return { result, loading, error, lookup, reset };
}

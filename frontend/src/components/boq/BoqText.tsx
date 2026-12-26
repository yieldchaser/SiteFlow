"use client";
import React, { useState } from "react";

const LIMIT = 160;

/** Tender descriptions run to a page each. One line of it is enough for a
 *  dropdown or a confirmation. */
export function shortBoqName(name: string, max = 90): string {
  const text = (name || "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/** A BOQ description, cut short with a way to read the rest. */
export default function BoqText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (!text || text.length <= LIMIT) return <>{text}</>;
  return (
    <>
      {open ? text : shortBoqName(text, LIMIT)}{" "}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
        className="text-primary font-semibold hover:underline whitespace-nowrap"
      >
        {open ? "Show less" : "Read all"}
      </button>
    </>
  );
}

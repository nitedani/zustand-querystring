"use client";
import { CounterPage } from "@/src/counter-page";

export default function About() {
  return (
    <CounterPage
      title="About page"
      link={{ href: "/", label: "Go to home page" }}
      helloNote="hello is persisted in the query string only on this(/about) page, as we set it in store.ts"
    />
  );
}

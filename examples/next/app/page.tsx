"use client";
import { CounterPage } from "@/src/counter-page";

export default function Home() {
  return (
    <CounterPage
      title="Home page"
      link={{ href: "/about", label: "Go to about page" }}
      helloNote="hello is NOT persisted in the query string on this(/) page, as we set it in store.ts"
    />
  );
}

"use client";

import { useState } from "react";

export function NewsletterForm() {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState("");

  async function subscribe(event: React.FormEvent) {
    event.preventDefault();
    try {
      const response = await fetch("/api/newsletter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email || undefined }),
      });
      const result = await response.json();
      setStatus(result.message ?? result.error);
    } catch {
      setStatus("Something went wrong.");
    }
  }

  return (
    <form className="newsletter" onSubmit={subscribe} noValidate>
      <label htmlFor="newsletter-email">Newsletter</label>
      <input
        id="newsletter-email"
        type="email"
        placeholder="you@example.com"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
      <button type="submit">Subscribe</button>
      <p role="status">{status}</p>
    </form>
  );
}

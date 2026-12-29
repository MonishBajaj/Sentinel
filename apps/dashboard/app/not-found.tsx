import Link from "next/link";

export default function NotFound() {
  return (
    <>
      <h1 className="mb-2">Page not found</h1>
      <p className="mb-4 text-muted">This project or run doesn&apos;t exist, or it was deleted.</p>
      <Link href="/" className="text-accent underline">
        Go to projects
      </Link>
    </>
  );
}

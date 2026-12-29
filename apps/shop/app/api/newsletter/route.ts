export async function POST(request: Request) {
  const body = await request.json();
  const email = body.email.trim().toLowerCase();
  if (!email.includes("@")) {
    return Response.json({ error: "Enter a valid email address." }, { status: 400 });
  }
  return Response.json({ message: "Thanks, you're on the list." });
}

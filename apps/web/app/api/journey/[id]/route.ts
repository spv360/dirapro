import { validateJourneyInput } from "../../../data/journey";
import { deleteItem, updateItem } from "../../../lib/journey-store";
import { authorizeOwner } from "../../../lib/owner-auth";
import { JourneyInputError } from "../../../lib/platform/supabase/journey";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Context) {
  const auth = await authorizeOwner(request);
  if (auth instanceof Response) return auth;

  const { id } = await params;
  const result = validateJourneyInput(await request.json().catch(() => null));
  if (!result.ok) return Response.json({ errors: result.errors }, { status: 422 });

  try {
    const item = await updateItem(id, auth.profileId, result.value);
    if (!item) return Response.json({ error: "Update not found." }, { status: 404 });
    return Response.json({ item });
  } catch (error) {
    if (error instanceof JourneyInputError) return Response.json({ error: error.message }, { status: 409 });
    throw error;
  }
}

export async function DELETE(request: Request, { params }: Context) {
  const auth = await authorizeOwner(request);
  if (auth instanceof Response) return auth;

  const { id } = await params;
  if (!(await deleteItem(id, auth.profileId))) {
    return Response.json({ error: "Update not found." }, { status: 404 });
  }
  return Response.json({ ok: true });
}

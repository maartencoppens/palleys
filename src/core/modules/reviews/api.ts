import { api } from "@/core/networking/api";
import type { ReviewFormView, ReviewModerationInput, ReviewSubmitInput } from "./types";

// ---------- Customer ----------

export async function postReviewLookup(input: { orderNumber: string; email: string; locale: string }) {
  await api.post("/reviews/lookup", input);
}

export async function postReviewForm(token: string) {
  const { data } = await api.post<ReviewFormView>("/reviews/form", { token });
  return data;
}

export async function postReview(input: ReviewSubmitInput) {
  const { data } = await api.post<{ ok: true }>("/reviews", input);
  return data;
}

// ---------- Backoffice ----------

export async function patchReview(id: string, input: ReviewModerationInput) {
  const { data } = await api.patch<{ id: string }>(`/admin/reviews/${id}`, input);
  return data;
}

import { z } from "zod";
import type { Hono } from "hono";
import type { AppContext } from "../app";
import { ownerRequired, type AppEnv } from "../auth/middleware";
import { detectConflicts, getHousehold, insertFact, listPeople } from "../services/facts";
import { createEvidenceRecord, upsertFactChunk } from "../services/records";
import { logAudit } from "../services/audit";
import { nowIso } from "../db";
import type { QuestionView } from "../../../shared/src/types";

const AnswerSchema = z.object({
  text: z.string().trim().min(1).max(500),
  visibility: z.enum(["household", "family", "owner_only"]).optional(),
});

function questionView(q: any, names: Map<number, string>): QuestionView {
  return {
    id: q.id,
    text: q.text,
    askedByRole: q.asked_by_role,
    askedByName: q.asked_by_person_id ? names.get(Number(q.asked_by_person_id)) ?? null : null,
    status: q.status,
    answerText: q.answer_text ?? null,
    answerFactId: q.answer_fact_id ?? null,
    createdAt: q.created_at,
    answeredAt: q.answered_at ?? null,
  };
}

export function registerQuestionRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  // Owner inbox: open questions the house could not answer, plus recently answered ones.
  app.get("/api/questions", (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const names = new Map(listPeople(ctx.db, auth.householdId).map((p) => [p.id, p.display_name]));
    const rows = ctx.db.all<any>(
      "SELECT * FROM questions WHERE household_id = ? ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, id DESC LIMIT 100",
      auth.householdId,
    );
    const questions = rows.map((q) => questionView(q, names));
    c.header("Cache-Control", "no-store");
    return c.json({ questions, open: questions.filter((q) => q.status === "open").length });
  });

  // Owner answers an open question by text/voice: files a Box-backed record, creates the fact, resolves the question.
  app.post("/api/questions/:id/answer", async (c) => {
    const auth = ownerRequired(c);
    if (auth instanceof Response) return auth;
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: { code: "invalid_request", message: "Question id is required." } }, 400);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = AnswerSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: "invalid_request", message: "Write an answer (1–500 characters)." } }, 400);
    }
    const q = ctx.db.get<any>("SELECT * FROM questions WHERE household_id = ? AND id = ?", auth.householdId, id);
    if (!q) return c.json({ error: { code: "not_found", message: "Question not found." } }, 404);
    if (q.status !== "open") {
      return c.json({ error: { code: "question_closed", message: "That question was already answered." } }, 409);
    }
    const household = getHousehold(ctx.db, auth.householdId);
    if (!household) return c.json({ error: { code: "not_found", message: "Household not found." } }, 404);
    const answerText = parsed.data.text;
    const visibility = parsed.data.visibility ?? "household";
    const now = nowIso();
    const day = now.slice(0, 10);
    const recordText = `Owner answer recorded by ${auth.displayName} on ${day} for the question: ${q.text}\n${answerText.replace(/\s+/g, " ")}`;
    let record;
    try {
      record = await createEvidenceRecord(ctx, household, {
        namePrefix: `answer-q${q.id}`,
        text: recordText,
        sensitivity: visibility,
        category: "records",
        actor: auth.displayName,
      });
    } catch {
      return c.json({ error: { code: "box_unavailable", message: "The answer could not be filed in Box. Nothing was changed." } }, 502);
    }
    const fact = insertFact(ctx.db, {
      householdId: household.id,
      subject: "Household",
      predicate: `answer_q${q.id}`,
      value: answerText,
      category: "questions",
      sensitivity: visibility,
      sourceKind: "owner",
      sourceDocumentId: record.id,
      boxFileId: record.box_file_id,
      quote: answerText,
      verifiedAt: now,
      expiresOn: null,
    });
    detectConflicts(ctx.db, household.id);
    try {
      await upsertFactChunk(ctx, household, fact);
    } catch {
      /* the Box-backed record is indexed; fact chunk retry can happen on later edits */
    }
    ctx.db.run(
      "UPDATE questions SET status = 'answered', answer_text = ?, answer_fact_id = ?, answered_at = ? WHERE household_id = ? AND id = ?",
      answerText,
      fact.id,
      now,
      household.id,
      q.id,
    );
    logAudit(ctx.db, {
      householdId: household.id,
      actorKind: auth.isDemo ? "demo" : "person",
      actorRole: "owner",
      action: "question.answered",
      target: String(q.id),
      meta: { factId: fact.id, visibility, recordDocId: record.id },
    });
    const updated = ctx.db.get<any>("SELECT * FROM questions WHERE id = ?", q.id)!;
    const names = new Map(listPeople(ctx.db, household.id).map((p) => [p.id, p.display_name]));
    return c.json({
      ok: true,
      question: questionView(updated, names),
      fact: {
        id: fact.id,
        subject: fact.subject,
        predicate: fact.predicate,
        value: fact.value,
        sensitivity: fact.sensitivity,
        verifiedAt: fact.verified_at,
        documentName: record.name,
        boxFileId: record.box_file_id,
      },
      record: { documentId: record.id, name: record.name, boxFileId: record.box_file_id },
    });
  });
}

import { Router } from "express";
import { eq, ilike, and, desc, type SQL } from "drizzle-orm";
import multer from "multer";
import path from "path";
import fs from "fs";
import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { db, documentsTable, documentLogsTable, usersTable, departmentsTable } from "@workspace/db";
import {
  UpdateDocumentBody,
  GetDocumentParams,
  UpdateDocumentParams,
  DeleteDocumentParams,
  ListDocumentLogsParams,
  CreateDocumentLogParams,
  CreateDocumentLogBody,
  ListDocumentsQueryParams,
  ReplaceDocumentAttachmentParams,
  ForwardDocumentParams,
  ForwardDocumentBody,
} from "@workspace/api-zod";
import { getUserRoleNames } from "./auth";

const router = Router();

// Role name that grants document-forwarding permission, in addition to the
// hardcoded super admin (user id 1).
export const FORWARD_DOCUMENTS_ROLE = "ئاڕاستەکردنی نووسراو";

async function canForwardDocuments(userId: number | undefined): Promise<boolean> {
  if (!userId) return false;
  if (userId === 1) return true;
  const roles = await getUserRoleNames(userId);
  return roles.includes(FORWARD_DOCUMENTS_ROLE);
}

// ── File upload setup ─────────────────────────────────────────
const uploadDir = path.join(process.cwd(), "uploads", "attachments");
fs.mkdirSync(uploadDir, { recursive: true });

/** Allowed attachment MIME types → canonical file extension */
const ALLOWED_ATTACHMENT_TYPES: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "image/jpeg": ".jpg",
  "image/png": ".png",
};

/** Map file extension → Content-Type for serving */
const EXT_TO_MIME: Record<string, string> = {
  ".pdf":  "application/pdf",
  ".doc":  "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".jpg":  "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png":  "image/png",
};

const storage = multer.diskStorage({
  destination: uploadDir,
  filename: (_req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const ext = ALLOWED_ATTACHMENT_TYPES[file.mimetype]
      ?? (path.extname(file.originalname).toLowerCase() || ".bin");
    cb(null, `${unique}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB
  fileFilter: (_req, file, cb) => {
    if (file.mimetype in ALLOWED_ATTACHMENT_TYPES) {
      cb(null, true);
    } else {
      cb(new Error("تەنها فایلی PDF، Word (.doc/.docx) و وێنە (.jpg/.png) قبووڵدەکرێن"));
    }
  },
});


// ── PDF stamp helper ──────────────────────────────────────────

const FONT_PATH_REGULAR = path.join(process.cwd(), "fonts", "NotoNaskhArabic-Regular.ttf");
const FONT_PATH_BOLD    = path.join(process.cwd(), "fonts", "NotoNaskhArabic-Bold.ttf");
let _cachedRegular: Buffer | null = null;
let _cachedBold: Buffer | null = null;

async function getArabicFontBytes(bold = false): Promise<Buffer> {
  if (bold) {
    if (!_cachedBold) _cachedBold = await fs.promises.readFile(FONT_PATH_BOLD);
    return _cachedBold;
  }
  if (!_cachedRegular) _cachedRegular = await fs.promises.readFile(FONT_PATH_REGULAR);
  return _cachedRegular;
}

/** Convert western digits 0-9 to Kurdish/Arabic-Indic numerals ٠-٩ */
function toKurdishNumerals(s: string): string {
  return s.replace(/[0-9]/g, (d) => "٠١٢٣٤٥٦٧٨٩"[parseInt(d)]);
}

/**
 * Appends a new dedicated stamp page to the PDF and draws the forwarding
 * note, date, and signature on it.  Using a fresh page guarantees the stamp
 * never overlaps any existing document content.
 * Text is bold and green; date uses Kurdish (Arabic-Indic) numerals.
 */
async function embedForwardStamp(opts: {
  pdfAbsPath: string;
  notes: string | null;
  sigAbsPath: string | null;
  date: Date;
}): Promise<Uint8Array> {
  const { pdfAbsPath, notes, sigAbsPath, date } = opts;

  const pdfBytes = await fs.promises.readFile(pdfAbsPath);
  const pdfDoc = await PDFDocument.load(pdfBytes);
  pdfDoc.registerFontkit(fontkit);

  // ── Embed bold font (fallback to regular if bold file is missing) ─────
  let boldFont: Awaited<ReturnType<typeof pdfDoc.embedFont>>;
  try {
    boldFont = await pdfDoc.embedFont(await getArabicFontBytes(true));
  } catch {
    boldFont = await pdfDoc.embedFont(await getArabicFontBytes(false));
  }

  // ── Signature image ───────────────────────────────────────────────────
  let sigImage: Awaited<ReturnType<typeof pdfDoc.embedPng>> | null = null;
  let sigDrawW = 0;
  let sigDrawH = 0;
  if (sigAbsPath && fs.existsSync(sigAbsPath)) {
    const sigBytes = await fs.promises.readFile(sigAbsPath);
    const ext = path.extname(sigAbsPath).toLowerCase();
    sigImage = ext === ".png"
      ? await pdfDoc.embedPng(sigBytes)
      : await pdfDoc.embedJpg(sigBytes);
    const { width: iw, height: ih } = sigImage.size();
    const scale = Math.min(220 / iw, 130 / ih);
    sigDrawW = iw * scale;
    sigDrawH = ih * scale;
  }

  // ── Add a new blank page (same size as the last existing page) ────────
  const srcPages = pdfDoc.getPages();
  const { width: pageW, height: pageH } = srcPages[srcPages.length - 1].getSize();
  const stampPage = pdfDoc.addPage([pageW, pageH]);

  // ── Layout constants ──────────────────────────────────────────────────
  const FS     = 13;                          // font size (slightly larger for readability)
  const LINE_H = 20;                          // line height
  const MARGIN = 40;                          // page margin
  const WRAP_W = pageW - MARGIN * 2;          // max text width (full usable width)
  const GREEN  = rgb(0.02, 0.50, 0.12);

  // ── Kurdish date string ───────────────────────────────────────────────
  const d = date;
  const dateStr = toKurdishNumerals(
    `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`
  );

  // ── Wrap notes into lines (with hard-clip for very long single tokens) ─
  const MAX_LINES = 10;
  const noteLines: string[] = [];
  if (notes && notes.trim()) {
    const words = notes.trim().split(/\s+/);
    let current = "";
    outer: for (const word of words) {
      // If a single word is wider than WRAP_W, clip it with "…"
      let safeWord = word;
      while (boldFont.widthOfTextAtSize(safeWord, FS) > WRAP_W && safeWord.length > 1) {
        safeWord = safeWord.slice(0, -1);
      }
      if (safeWord !== word) safeWord += "…";

      const candidate = current ? `${current} ${safeWord}` : safeWord;
      if (boldFont.widthOfTextAtSize(candidate, FS) > WRAP_W) {
        if (current) {
          noteLines.push(current);
          if (noteLines.length >= MAX_LINES) break outer;
        }
        current = safeWord;
      } else {
        current = candidate;
      }
    }
    if (current && noteLines.length < MAX_LINES) noteLines.push(current);
  }

  // ── Draw content top-down from upper margin ───────────────────────────
  let curY = pageH - MARGIN;

  // Signature at the top-left, large and prominent
  if (sigImage) {
    stampPage.drawImage(sigImage, {
      x: MARGIN,
      y: curY - sigDrawH,
      width: sigDrawW,
      height: sigDrawH,
    });
    curY -= sigDrawH + 14;
  }

  // Note lines
  for (const line of noteLines) {
    stampPage.drawText(line, {
      x: MARGIN,
      y: curY - FS,   // y is baseline in pdf-lib
      font: boldFont,
      size: FS,
      color: GREEN,
    });
    curY -= LINE_H;
  }

  // Gap between notes and date
  curY -= 6;

  // Date
  stampPage.drawText(dateStr, {
    x: MARGIN,
    y: curY - FS,
    font: boldFont,
    size: FS,
    color: GREEN,
  });

  return pdfDoc.save();
}

// ── Helpers ───────────────────────────────────────────────────
async function getDocumentWithCreator(id: number) {
  const [doc] = await db
    .select({
      id: documentsTable.id,
      document_number: documentsTable.document_number,
      document_date: documentsTable.document_date,
      subject: documentsTable.subject,
      creator_id: documentsTable.creator_id,
      creator_name: usersTable.full_name,
      current_status: documentsTable.current_status,
      file_path: documentsTable.file_path,
      created_at: documentsTable.created_at,
      updated_at: documentsTable.updated_at,
    })
    .from(documentsTable)
    .leftJoin(usersTable, eq(documentsTable.creator_id, usersTable.id))
    .where(eq(documentsTable.id, id))
    .limit(1);
  return doc;
}

// ── Routes ────────────────────────────────────────────────────

// GET /documents/next-number
// Must be registered before /documents/:id to avoid route conflict
router.get("/documents/next-number", async (_req, res) => {
  const [last] = await db
    .select({ document_number: documentsTable.document_number })
    .from(documentsTable)
    .orderBy(desc(documentsTable.id))
    .limit(1);

  let nextNum = 1;
  if (last) {
    const match = last.document_number.match(/(\d+)$/);
    if (match) nextNum = parseInt(match[1], 10) + 1;
  }

  return res.json({ next_number: String(nextNum).padStart(3, "0") });
});

// GET /documents
router.get("/documents", async (req, res) => {
  const parsed = ListDocumentsQueryParams.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Invalid query parameters" });
  const { search, status } = parsed.data;

  const conditions: SQL[] = [];
  if (search) conditions.push(ilike(documentsTable.subject, `%${search}%`));
  if (status) conditions.push(eq(documentsTable.current_status, status));

  const rows = await db
    .select({
      id: documentsTable.id,
      document_number: documentsTable.document_number,
      document_date: documentsTable.document_date,
      subject: documentsTable.subject,
      creator_id: documentsTable.creator_id,
      creator_name: usersTable.full_name,
      current_status: documentsTable.current_status,
      file_path: documentsTable.file_path,
      created_at: documentsTable.created_at,
      updated_at: documentsTable.updated_at,
    })
    .from(documentsTable)
    .leftJoin(usersTable, eq(documentsTable.creator_id, usersTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(documentsTable.document_date));

  return res.json(rows);
});

// POST /documents — multipart/form-data with PDF attachment
router.post("/documents", upload.single("attachment"), async (req, res) => {
  const creatorId = req.session?.userId;
  if (!creatorId) return res.status(401).json({ error: "Authentication required" });

  if (!req.file) return res.status(400).json({ error: "PDF attachment is required" });

  const { document_number, document_date, subject, current_status } = req.body as Record<string, string>;
  if (!document_number?.trim() || !document_date?.trim() || !subject?.trim()) {
    return res.status(400).json({ error: "document_number, document_date, and subject are required" });
  }
  if (document_number.length > 100 || subject.length > 255) {
    return res.status(400).json({ error: "Field exceeds maximum length" });
  }

  const [existing] = await db
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .where(eq(documentsTable.document_number, document_number.trim()))
    .limit(1);
  if (existing) return res.status(409).json({ error: "Document number already exists" });

  const filePath = `attachments/${req.file.filename}`;

  const parsedDate = new Date(document_date.trim());
  if (isNaN(parsedDate.getTime())) {
    return res.status(400).json({ error: "Invalid document_date format" });
  }

  const [doc] = await db
    .insert(documentsTable)
    .values({
      document_number: document_number.trim(),
      document_date: parsedDate.toISOString().slice(0, 10),
      subject: subject.trim(),
      file_path: filePath,
      creator_id: creatorId,
      current_status: current_status?.trim() || "نوێ",
    })
    .returning();

  await db.insert(documentLogsTable).values({
    document_id: doc.id,
    user_id: creatorId,
    action: "نوسراوەکە دروستکرا",
    notes: null,
  });

  const result = await getDocumentWithCreator(doc.id);
  return res.status(201).json(result);
});

// GET /documents/:id
router.get("/documents/:id", async (req, res) => {
  const parsed = GetDocumentParams.safeParse(req.params);
  if (!parsed.success) return res.status(400).json({ error: "Invalid document ID" });

  const doc = await getDocumentWithCreator(parsed.data.id);
  if (!doc) return res.status(404).json({ error: "Document not found" });
  return res.json(doc);
});

// POST /documents/:id/attachment — replace the PDF attachment
router.post("/documents/:id/attachment", upload.single("attachment"), async (req, res) => {
  const userId = req.session?.userId;
  if (!userId) return res.status(401).json({ error: "Authentication required" });

  const paramParsed = ReplaceDocumentAttachmentParams.safeParse(req.params);
  if (!paramParsed.success) return res.status(400).json({ error: "Invalid document ID" });

  if (!req.file) return res.status(400).json({ error: "PDF attachment is required" });

  const [existing] = await db
    .select({ id: documentsTable.id, file_path: documentsTable.file_path })
    .from(documentsTable)
    .where(eq(documentsTable.id, paramParsed.data.id))
    .limit(1);

  if (!existing) {
    // Clean up the uploaded file since the document doesn't exist.
    fs.unlink(req.file.path, () => {});
    return res.status(404).json({ error: "Document not found" });
  }

  const newFilePath = `attachments/${req.file.filename}`;
  const oldFilePath = existing.file_path;

  await db
    .update(documentsTable)
    .set({ file_path: newFilePath, updated_at: new Date() })
    .where(eq(documentsTable.id, paramParsed.data.id));

  await db.insert(documentLogsTable).values({
    document_id: paramParsed.data.id,
    user_id: userId,
    action: "هاوپێچی نووسراو نوێکرایەوە",
    notes: null,
  });

  // Remove the old file from disk now that the DB record points to the new one.
  if (oldFilePath) {
    const oldAbsolutePath = path.join(process.cwd(), "uploads", oldFilePath);
    fs.unlink(oldAbsolutePath, () => {});
  }

  const result = await getDocumentWithCreator(paramParsed.data.id);
  return res.json(result);
});

// POST /documents/:id/forward
router.post("/documents/:id/forward", async (req, res) => {
  const userId = req.session?.userId;
  const allowed = await canForwardDocuments(userId);
  if (!allowed) {
    return res.status(403).json({ error: "تۆ دەسەڵاتی ئاڕاستەکردنی نووسراوت نییە" });
  }

  const paramParsed = ForwardDocumentParams.safeParse(req.params);
  if (!paramParsed.success) return res.status(400).json({ error: "Invalid document ID" });

  const parsed = ForwardDocumentBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const docId = paramParsed.data.id;

  // Load document, department, and user in parallel
  const [[existing], [department], [user]] = await Promise.all([
    db
      .select({ id: documentsTable.id, file_path: documentsTable.file_path })
      .from(documentsTable)
      .where(eq(documentsTable.id, docId))
      .limit(1),
    db
      .select({ id: departmentsTable.id, name: departmentsTable.name })
      .from(departmentsTable)
      .where(eq(departmentsTable.id, parsed.data.department_id))
      .limit(1),
    db
      .select({ id: usersTable.id, full_name: usersTable.full_name, signature_image: usersTable.signature_image })
      .from(usersTable)
      .where(eq(usersTable.id, userId!))
      .limit(1),
  ]);

  if (!existing) return res.status(404).json({ error: "Document not found" });
  if (!department) return res.status(400).json({ error: "Department not found" });

  const newStatus = `ئاڕاستەکرا بۆ: ${department.name}`;
  const notes = parsed.data.notes || null;

  // ── Embed stamp (+ signature if available) onto PDF ──
  let newFilePath = existing.file_path;
  if (existing.file_path) {
    const pdfAbsPath = path.join(process.cwd(), "uploads", existing.file_path);
    if (fs.existsSync(pdfAbsPath)) {
      try {
        // Resolve signature path
        let sigAbsPath: string | null = null;
        if (user?.signature_image) {
          const sigFilename = path.basename(user.signature_image);
          const candidate = path.join(process.cwd(), "uploads", "signatures", sigFilename);
          if (fs.existsSync(candidate)) sigAbsPath = candidate;
        }

        const stampedBytes = await embedForwardStamp({
          pdfAbsPath,
          notes,
          sigAbsPath,
          date: new Date(),
        });

        const newFilename = `forwarded-${Date.now()}-${path.basename(existing.file_path)}`;
        const newAbsPath = path.join(process.cwd(), "uploads", "attachments", newFilename);
        await fs.promises.writeFile(newAbsPath, stampedBytes);
        newFilePath = `attachments/${newFilename}`;
      } catch (err) {
        // Non-fatal: log and continue without stamping
        console.error("Stamp embedding failed, forwarding without stamp:", err);
      }
    }
  }

  // Update document status and file path
  await db
    .update(documentsTable)
    .set({ current_status: newStatus, file_path: newFilePath, updated_at: new Date() })
    .where(eq(documentsTable.id, docId));

  const stampApplied = newFilePath !== existing.file_path;
  const actionLabel = stampApplied
    ? `نووسراوەکە ئاڕاستەکرا بۆ: ${department.name} (هامش و ئیمزا تومارکرا)`
    : `نووسراوەکە ئاڕاستەکرا بۆ: ${department.name}`;

  await db.insert(documentLogsTable).values({
    document_id: docId,
    user_id: userId ?? null,
    action: actionLabel,
    notes,
  });

  const result = await getDocumentWithCreator(docId);
  return res.json(result);
});

// PATCH /documents/:id
router.patch("/documents/:id", async (req, res) => {
  const paramParsed = UpdateDocumentParams.safeParse(req.params);
  if (!paramParsed.success) return res.status(400).json({ error: "Invalid document ID" });

  const parsed = UpdateDocumentBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const [exists] = await db
    .select({ id: documentsTable.id, current_status: documentsTable.current_status })
    .from(documentsTable)
    .where(eq(documentsTable.id, paramParsed.data.id))
    .limit(1);
  if (!exists) return res.status(404).json({ error: "Document not found" });

  if (parsed.data.document_number) {
    const [dup] = await db
      .select({ id: documentsTable.id })
      .from(documentsTable)
      .where(eq(documentsTable.document_number, parsed.data.document_number))
      .limit(1);
    if (dup && dup.id !== paramParsed.data.id)
      return res.status(409).json({ error: "Document number already exists" });
  }

  await db
    .update(documentsTable)
    .set({
      ...parsed.data,
      document_date: parsed.data.document_date
        ? parsed.data.document_date.toISOString().slice(0, 10)
        : undefined,
      updated_at: new Date(),
    })
    .where(eq(documentsTable.id, paramParsed.data.id));

  if (parsed.data.current_status && parsed.data.current_status !== exists.current_status) {
    await db.insert(documentLogsTable).values({
      document_id: paramParsed.data.id,
      user_id: req.session?.userId ?? null,
      action: `دۆخ گۆڕدرا بۆ: ${parsed.data.current_status}`,
      notes: null,
    });
  } else {
    await db.insert(documentLogsTable).values({
      document_id: paramParsed.data.id,
      user_id: req.session?.userId ?? null,
      action: "نوێکرایەوە",
      notes: null,
    });
  }

  const result = await getDocumentWithCreator(paramParsed.data.id);
  return res.json(result);
});

// DELETE /documents/:id
router.delete("/documents/:id", async (req, res) => {
  const parsed = DeleteDocumentParams.safeParse(req.params);
  if (!parsed.success) return res.status(400).json({ error: "Invalid document ID" });

  const [doc] = await db
    .delete(documentsTable)
    .where(eq(documentsTable.id, parsed.data.id))
    .returning();
  if (!doc) return res.status(404).json({ error: "Document not found" });
  return res.status(204).send();
});

// GET /documents/:id/logs
router.get("/documents/:id/logs", async (req, res) => {
  const parsed = ListDocumentLogsParams.safeParse(req.params);
  if (!parsed.success) return res.status(400).json({ error: "Invalid document ID" });

  const [doc] = await db
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .where(eq(documentsTable.id, parsed.data.id))
    .limit(1);
  if (!doc) return res.status(404).json({ error: "Document not found" });

  const logs = await db
    .select({
      id: documentLogsTable.id,
      document_id: documentLogsTable.document_id,
      user_id: documentLogsTable.user_id,
      user_name: usersTable.full_name,
      action: documentLogsTable.action,
      notes: documentLogsTable.notes,
      timestamp: documentLogsTable.timestamp,
    })
    .from(documentLogsTable)
    .leftJoin(usersTable, eq(documentLogsTable.user_id, usersTable.id))
    .where(eq(documentLogsTable.document_id, parsed.data.id))
    .orderBy(documentLogsTable.timestamp); // asc — oldest first, matching original model

  return res.json(logs);
});

// POST /documents/:id/logs
router.post("/documents/:id/logs", async (req, res) => {
  const paramParsed = CreateDocumentLogParams.safeParse(req.params);
  if (!paramParsed.success) return res.status(400).json({ error: "Invalid document ID" });

  const parsed = CreateDocumentLogBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid input" });

  const [doc] = await db
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .where(eq(documentsTable.id, paramParsed.data.id))
    .limit(1);
  if (!doc) return res.status(404).json({ error: "Document not found" });

  const [log] = await db
    .insert(documentLogsTable)
    .values({
      document_id: paramParsed.data.id,
      user_id: req.session?.userId ?? null,
      action: parsed.data.action,
      notes: parsed.data.notes ?? null,
    })
    .returning();

  return res.status(201).json(log);
});

// POST /documents/:id/sign — embed the current user's signature onto the PDF
router.post("/documents/:id/sign", async (req, res) => {
  const userId = req.session?.userId;
  if (!userId) return res.status(401).json({ error: "Authentication required" });

  const docId = parseInt(req.params.id, 10);
  if (isNaN(docId)) return res.status(400).json({ error: "Invalid document ID" });

  // Load document + user in parallel
  const [[doc], [user]] = await Promise.all([
    db
      .select({ id: documentsTable.id, file_path: documentsTable.file_path })
      .from(documentsTable)
      .where(eq(documentsTable.id, docId))
      .limit(1),
    db
      .select({ id: usersTable.id, full_name: usersTable.full_name, signature_image: usersTable.signature_image })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1),
  ]);

  if (!doc) return res.status(404).json({ error: "Document not found" });
  if (!user?.signature_image) {
    return res.status(422).json({ error: "تۆ هێشتا ئیمزای ئەلیکترۆنیت نەناردووە. تکایە لە پرۆفایلەکەت ئیمزاکەت زیاد بکە." });
  }

  // Read files from disk
  const pdfAbsPath = path.join(process.cwd(), "uploads", doc.file_path);
  if (!fs.existsSync(pdfAbsPath)) {
    return res.status(404).json({ error: "فایلی PDF نەدۆزرایەوە" });
  }

  const sigFilename = path.basename(user.signature_image);
  const sigAbsPath = path.join(process.cwd(), "uploads", "signatures", sigFilename);
  if (!fs.existsSync(sigAbsPath)) {
    return res.status(422).json({ error: "فایلی ئیمزا نەدۆزرایەوە. تکایە ئیمزاکەت دووبارە بارگیری بکە." });
  }

  const [pdfBytes, sigBytes] = await Promise.all([
    fs.promises.readFile(pdfAbsPath),
    fs.promises.readFile(sigAbsPath),
  ]);

  // Embed signature onto the last page
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const pages = pdfDoc.getPages();
  const lastPage = pages[pages.length - 1];
  const { width, height } = lastPage.getSize();

  const ext = path.extname(sigFilename).toLowerCase();
  let sigImage;
  if (ext === ".png") {
    sigImage = await pdfDoc.embedPng(sigBytes);
  } else {
    sigImage = await pdfDoc.embedJpg(sigBytes);
  }

  // Scale the signature so it fits in a ~160×80 pt box, preserving aspect ratio
  const maxW = 160, maxH = 80;
  const { width: iw, height: ih } = sigImage.size();
  const scale = Math.min(maxW / iw, maxH / ih);
  const sigW = iw * scale;
  const sigH = ih * scale;

  // Place at bottom-left with 30pt margin (RTL: right side = width - margin - sigW)
  const x = width - sigW - 30;
  const y = 30;

  lastPage.drawImage(sigImage, { x, y, width: sigW, height: sigH });

  // Save signed PDF to a new file (keep original intact)
  const signedBytes = await pdfDoc.save();
  const newFilename = `signed-${Date.now()}-${path.basename(doc.file_path)}`;
  const newAbsPath = path.join(process.cwd(), "uploads", "attachments", newFilename);
  await fs.promises.writeFile(newAbsPath, signedBytes);

  const newFilePath = `attachments/${newFilename}`;

  // Update DB and log
  await db
    .update(documentsTable)
    .set({ file_path: newFilePath, updated_at: new Date() })
    .where(eq(documentsTable.id, docId));

  await db.insert(documentLogsTable).values({
    document_id: docId,
    user_id: userId,
    action: `ئیمزای ئەلیکترۆنی کرا`,
    notes: `ئیمزاکرا لەلایەن: ${user.full_name}`,
  });

  const result = await getDocumentWithCreator(docId);
  return res.json(result);
});

// GET /documents/uploads/attachments/:filename — authenticated inline view
// file_path in DB is stored as "attachments/<filename>", so this route mirrors that shape.
router.get("/documents/uploads/attachments/:filename", (req, res) => {
  if (!req.session?.userId) {
    return res.status(401).json({ error: "Authentication required" });
  }
  const filename = path.basename(req.params.filename); // prevent path traversal
  const filePath = path.join(process.cwd(), "uploads", "attachments", filename);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: "File not found" });
  }
  const ext = path.extname(filename).toLowerCase();
  const mime = EXT_TO_MIME[ext] ?? "application/octet-stream";
  res.setHeader("Content-Type", mime);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.sendFile(filePath);
});

// GET /documents/:id/download — force-download the attached PDF with a clean filename
router.get("/documents/:id/download", async (req, res) => {
  if (!req.session?.userId) {
    return res.status(401).json({ error: "Authentication required" });
  }
  const idParsed = GetDocumentParams.safeParse(req.params);
  if (!idParsed.success) return res.status(400).json({ error: "Invalid document ID" });

  const [doc] = await db
    .select({
      id: documentsTable.id,
      document_number: documentsTable.document_number,
      file_path: documentsTable.file_path,
    })
    .from(documentsTable)
    .where(eq(documentsTable.id, idParsed.data.id))
    .limit(1);

  if (!doc) return res.status(404).json({ error: "Document not found" });
  if (!doc.file_path) return res.status(404).json({ error: "No attachment for this document" });

  const filename = path.basename(doc.file_path);
  const filePath = path.join(process.cwd(), "uploads", "attachments", filename);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: "File not found on disk" });
  }

  // Use the document number + real extension as the download filename
  const ext = path.extname(filename).toLowerCase() || ".bin";
  const mime = EXT_TO_MIME[ext] ?? "application/octet-stream";
  const safeDocNumber = doc.document_number.replace(/[^\w\-٠-٩]/g, "_");
  const downloadName = `${safeDocNumber || `document-${doc.id}`}${ext}`;
  res.setHeader("Content-Type", mime);
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${downloadName}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
  );
  return res.sendFile(filePath);
});

export default router;

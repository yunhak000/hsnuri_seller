import ExcelJS from "exceljs";
import { TChannel, THansomResultMap } from "@/lib/types";
import { OTHER_ORDER_HEADERS } from "../mappings/orderHeaders";
import { readWorkbook, getFirstSheet, readHeadersAuto } from "./read";

const channelOrderKeyHeader: Record<Exclude<TChannel, "MANDARINSPOON">, string> = {
  NAVER: "상품주문번호",
  TOSS: "주문상품번호",
  COUPANG: "주문번호",
};

const channelTrackingHeader: Record<TChannel, string> = {
  NAVER: "송장번호",
  TOSS: "송장번호",
  COUPANG: "운송장번호",
  MANDARINSPOON: "운송장번호",
};

const findHeaderCol = (headers: string[], target: string) => {
  const exact = headers.indexOf(target);
  if (exact !== -1) return exact + 1;

  const normalizedTarget = target.replace(/\s/g, "");
  const partial = headers.findIndex((h) =>
    String(h ?? "")
      .replace(/\s/g, "")
      .includes(normalizedTarget),
  );

  return partial !== -1 ? partial + 1 : -1;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

const setTextCell = (cell: ExcelJS.Cell, value: unknown) => {
  cell.value = value == null ? "" : String(value);
  cell.numFmt = "@";
};

// ✅ 날짜 컬럼 표시 형식 강제
const setDateColumnFormat = (ws: ExcelJS.Worksheet, colIndex: number) => {
  ws.getColumn(colIndex).numFmt = "yyyy-mm-dd hh:mm";
};

const toArrayBuffer = (out: unknown): ArrayBuffer => {
  if (out instanceof ArrayBuffer) return out;

  if (
    typeof SharedArrayBuffer !== "undefined" &&
    out instanceof SharedArrayBuffer
  ) {
    const ab = new ArrayBuffer(out.byteLength);
    new Uint8Array(ab).set(new Uint8Array(out));
    return ab;
  }

  if (out instanceof Uint8Array) {
    const ab = new ArrayBuffer(out.byteLength);
    new Uint8Array(ab).set(out);
    return ab;
  }

  throw new Error("엑셀 버퍼 변환에 실패했어요.");
};

// ✅ 네이버 "배송메세지" 셀 값 읽기 (수식 셀 대응)
const getCellText = (v: ExcelJS.CellValue | undefined) => {
  if (v == null) return "";
  if (
    typeof v === "string" ||
    typeof v === "number" ||
    typeof v === "boolean"
  ) {
    return String(v).trim();
  }
  // ExcelJS formula cell: { formula, result }
  if (isRecord(v) && "result" in v) {
    return String(v.result ?? "").trim();
  }
  return String(v).trim();
};

export const fillTrackingToOriginal = async (
  channel: TChannel,
  originalArrayBuffer: ArrayBuffer,
  hansomMap: THansomResultMap,
): Promise<ArrayBuffer> => {
  const wb = await readWorkbook(originalArrayBuffer);
  const ws = getFirstSheet(wb);

  if (channel === "NAVER") {
    ws.name = "발송처리";
  }

  let { headers, headerRowIndex } = readHeadersAuto(ws);

  // NAVER: 디스크립션 제거 후 재탐색
  if (channel === "NAVER" && headerRowIndex > 1) {
    ws.spliceRows(1, headerRowIndex - 1);
    ({ headers, headerRowIndex } = readHeadersAuto(ws));
  }

  const keyHeaders =
    channel === "MANDARINSPOON"
      ? OTHER_ORDER_HEADERS
      : [channelOrderKeyHeader[channel]];
  const trackingHeader = channelTrackingHeader[channel];

  const keyCols = keyHeaders
    .map((header) =>
      channel === "MANDARINSPOON"
        ? headers.indexOf(header) + 1
        : findHeaderCol(headers, header),
    )
    .filter((col) => col > 0);
  const trackCol = findHeaderCol(headers, trackingHeader);

  if (!keyCols.length)
    throw new Error(
      `${channel} 엑셀에서 주문번호 컬럼(${keyHeaders.join("/")})을 찾지 못했어요.`,
    );
  if (trackCol <= 0)
    throw new Error(
      `${channel} 엑셀에서 운송장 컬럼(${trackingHeader})을 찾지 못했어요.`,
    );

  // 지수표기/자동변환 방지
  for (const col of keyCols) ws.getColumn(col).numFmt = "@";
  ws.getColumn(trackCol).numFmt = "@";

  // ✅ NAVER 날짜 컬럼들이 숫자로 보이는 문제 해결
  if (channel === "NAVER") {
    const dateHeaders = ["발주확인일", "발송기한"];
    for (const h of dateHeaders) {
      const c = findHeaderCol(headers, h);
      if (c > 0) setDateColumnFormat(ws, c);
    }
  }

  // ✅ TOSS: 구양식 택배사코드 / 신양식 택배사에 CJ대한통운 고정값 채우기
  let tossCourierCol = -1;
  let tossStatusCol = -1;
  if (channel === "TOSS") {
    tossCourierCol = findHeaderCol(headers, "택배사코드");
    if (tossCourierCol <= 0) tossCourierCol = findHeaderCol(headers, "택배사");
    tossStatusCol = findHeaderCol(headers, "주문상태");
  }

  if (channel === "TOSS" && tossCourierCol <= 0) {
    throw new Error(
      "토스 엑셀에서 '택배사코드' 또는 '택배사' 컬럼을 찾지 못했어요.",
    );
  }
  if (channel === "TOSS" && tossStatusCol <= 0) {
    throw new Error("토스 엑셀에서 '주문상태' 컬럼을 찾지 못했어요.");
  }

  if (channel === "TOSS") {
    ws.getColumn(tossCourierCol).numFmt = "@"; // 텍스트 고정
    ws.getColumn(tossStatusCol).numFmt = "@"; // 텍스트 고정
  }

  // ✅ NAVER: 통합배송지/배송메세지 컬럼 찾아서 "주소=메세지"면 메세지 비우기(수식 제거)
  const naverAddrCol =
    channel === "NAVER" ? findHeaderCol(headers, "통합배송지") : -1;
  const naverMsgCol =
    channel === "NAVER" ? findHeaderCol(headers, "배송메세지") : -1;
  const naverCourierCol =
    channel === "NAVER" ? findHeaderCol(headers, "택배사") : -1;

  for (let r = headerRowIndex + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);

    const key = keyCols
      .map((col) => String(row.getCell(col).value ?? "").trim())
      .find(Boolean);
    if (!key) continue;

    const tracking = hansomMap.get(key);
    if (tracking) {
      setTextCell(row.getCell(trackCol), tracking);

      // ✅ 네이버면 송장번호가 채워진 행의 택배사를 항상 CJ대한통운으로 덮어쓰기
      if (channel === "NAVER" && naverCourierCol > 0) {
        setTextCell(row.getCell(naverCourierCol), "CJ대한통운");
      }

      // ✅ 토스면 송장번호가 채워진 행에만 주문상태를 "배송중"으로 변경
      if (channel === "TOSS" && tossStatusCol > 0) {
        setTextCell(row.getCell(tossStatusCol), "배송중");
      }
    }

    // ✅ 토스면 택배사(코드) 고정값도 채움
    if (channel === "TOSS" && tossCourierCol > 0) {
      setTextCell(row.getCell(tossCourierCol), "CJ대한통운");
    }

    // ✅ 네이버: 배송메세지가 비었는데 "통합배송지로 표시되는" 케이스 방지
    // - 배송메세지 셀이 수식인 경우 result가 주소로 나올 수 있음 → 값 자체를 ""로 덮어 수식 제거
    if (channel === "NAVER" && naverAddrCol > 0 && naverMsgCol > 0) {
      const addr = getCellText(row.getCell(naverAddrCol).value);
      const msgCell = row.getCell(naverMsgCol);
      const msg = getCellText(msgCell.value);

      if (addr && msg && addr === msg) {
        msgCell.value = ""; // ✅ 수식까지 제거
        msgCell.numFmt = "@";
      }
    }

    row.commit();
  }

  const out = await wb.xlsx.writeBuffer();
  return toArrayBuffer(out);
};

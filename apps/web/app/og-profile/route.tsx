import { ImageResponse } from "next/og";

export const dynamic = "force-static";

/** Branded social preview for profiles without a public photo. Contains no profile data. */
export function GET() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: 96,
          background: "#f7f5f0",
          color: "#111318",
        }}
      >
        <div style={{ display: "flex", fontSize: 112, fontWeight: 700 }}>
          Dira<span style={{ color: "#3157d5" }}>Pro</span>
        </div>
        <div style={{ display: "flex", marginTop: 24, fontSize: 40, color: "#5d6470" }}>
          Professional identity and knowledge
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}

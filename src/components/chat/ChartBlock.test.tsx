import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageContent } from "./MessageContent";

const fence = (json: string) => "Here:\n\n```chart\n" + json + "\n```\n";

describe("charts in a reply", () => {
  it("draws a line chart instead of showing the JSON", () => {
    const html = renderToStaticMarkup(
      <MessageContent
        content={fence(
          '{"type":"line","title":"Papers","labels":["1980","2020"],"series":[{"values":[0.9,3.3]}]}'
        )}
      />
    );
    expect(html).toContain("<svg");
    expect(html).toContain("<path");
    expect(html).toContain("Papers");
    expect(html).not.toContain("&quot;series&quot;");
  });

  it("draws bars and a pie with a legend", () => {
    const bars = renderToStaticMarkup(
      <MessageContent
        content={fence(
          '{"type":"bar","labels":["a","b"],"series":[{"name":"x","values":[1,2]},{"name":"y","values":[3,4]}]}'
        )}
      />
    );
    expect(bars.match(/<rect/g)?.length).toBe(4);
    expect(bars).toContain("</span>y</span>");
    const pie = renderToStaticMarkup(
      <MessageContent
        content={fence(
          '{"type":"pie","labels":["Asia","Europe"],"values":[60,40]}'
        )}
      />
    );
    expect(pie).toContain("Asia · 60%");
  });

  it("says a chart is coming while its JSON is unfinished", () => {
    const html = renderToStaticMarkup(
      <MessageContent content={'```chart\n{"type":"bar","values":[1,'} />
    );
    expect(html).toContain("Drawing chart");
  });
});

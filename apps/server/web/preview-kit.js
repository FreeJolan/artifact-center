// Third-party code for the viewer's previews, bundled into public/_artc/vendor/preview-kit.js by `pnpm build`.
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import powershell from 'highlight.js/lib/languages/powershell';
import protobuf from 'highlight.js/lib/languages/protobuf';
import scala from 'highlight.js/lib/languages/scala';
import { marked } from 'marked';

// Languages that packages/core/src/mime.ts maps file extensions to, beyond highlight.js's common set.
hljs.registerLanguage('dart', dart);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('powershell', powershell);
hljs.registerLanguage('protobuf', protobuf);
hljs.registerLanguage('scala', scala);

export { DOMPurify, hljs, marked };

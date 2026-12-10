"""List AcroForm fields or fill named text fields from a JSON file."""
import argparse
import io
import json
from pypdf import PdfReader, PdfWriter

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('source')
parser.add_argument('--values', help='JSON object mapping field names to text')
parser.add_argument('--output')
args = parser.parse_args()
fields = PdfReader(args.source).get_fields() or {}
if not args.values:
    print(json.dumps({k: v.get('/FT') for k, v in fields.items()}, ensure_ascii=False))
else:
    if not args.output:
        parser.error('--output is required with --values')
    with open(args.values, encoding='utf-8') as stream:
        values = json.load(stream)
    if not isinstance(values, dict) or not values or any(
        k not in fields or fields[k].get('/FT') != '/Tx' or not isinstance(v, str)
        for k, v in values.items()
    ):
        parser.error('Supply a nonempty mapping of existing text fields to strings')
    writer = PdfWriter(clone_from=args.source)
    writer.update_page_form_field_values(None, values, auto_regenerate=False)
    buffer = io.BytesIO()
    writer.write(buffer)
    actual = PdfReader(buffer).get_fields() or {}
    if any(actual.get(k, {}).get('/V') != v for k, v in values.items()):
        raise ValueError('Reopened field values did not match the request')
    with open(args.output, 'xb') as out:
        out.write(buffer.getvalue())

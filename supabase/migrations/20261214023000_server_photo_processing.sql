drop policy if exists "Candidates upload own profile photos" on storage.objects;
drop policy if exists "Candidates update own profile photos" on storage.objects;
drop policy if exists "Candidates delete own profile photos" on storage.objects;

update storage.buckets
set file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg']
where id = 'candidate-photos';

"""Lets one repository's workflows publish its site to Firebase Hosting with no key stored, and tells GitHub where to. Run
once by the account that owns the Google Cloud project, signed in to gcloud and to gh. Running it again changes nothing that
is already there, except that it sets the secrets again.

    python setup.py <owner/repository> <Google Cloud project> <live Hosting site>

It makes two sign-ins, each with an account and a provider of its own, so a push to main can never sign in as the release:

    preview   a push to main, in preview.yml      -> the site <live site>-preview
    live      a tag release-<x.y.z>, in release.yml -> the live site

GitHub's own token for such a run is exchanged for one of a service account that holds Firebase Hosting Admin and the right to
have its calls counted against the project, and no other role. The repository is known by its number, which no other
repository can take over: one that is replaced by a new repository of the same name needs this again.
"""
import json
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROLES = ("roles/firebasehosting.admin", "roles/serviceusage.serviceUsageConsumer")
HOSTING = "https://firebasehosting.googleapis.com/v1beta1"


def run(tool, *arguments, check=True, secret=None):
    ran = subprocess.run([shutil.which(tool) or tool, *arguments], input=secret, capture_output=True, text=True)
    if check and ran.returncode:
        raise SystemExit(f"{tool} {' '.join(arguments[:4])}: {ran.stderr}")
    return ran.stdout.strip() if not ran.returncode else None


def gcloud(*arguments, check=True):
    return run("gcloud", *arguments, "--quiet", check=check)


def hosting(method, path, project, body=None):
    request = urllib.request.Request(f"{HOSTING}/{path}", None if body is None else json.dumps(body).encode(), method=method, headers={
        "Authorization": f"Bearer {gcloud('auth', 'print-access-token')}", "x-goog-user-project": project,
        "Content-Type": "application/json"})
    with urllib.request.urlopen(request) as answer:
        return json.load(answer)


def add_site(project, site):
    """Adds the Hosting site to the project, keeping its last 5 releases; one that is there already stays as it is."""
    try:
        hosting("GET", f"projects/{project}/sites/{site}", project)
    except urllib.error.HTTPError as missing:
        if missing.code not in (403, 404):
            raise
        hosting("POST", f"projects/{project}/sites?siteId={site}", project, {})
        hosting("PATCH", f"sites/{site}/config?updateMask=maxVersions", project, {"maxVersions": "5"})
        print(f"{site}: added")


def sign_in(repository, number, project, project_number, site, name, pool, when, workflow, prefix, site_secret):
    here = f"--project={project}"
    account = provider = f"{name}-{workflow.removesuffix('.yml')}"  # at most 30 characters
    member = f"{account}@{project}.iam.gserviceaccount.com"
    if gcloud("iam", "service-accounts", "describe", member, here, check=False) is None:
        gcloud("iam", "service-accounts", "create", account, f"--display-name={repository} {workflow}", here)
        time.sleep(10)  # Google takes a moment to know a new account
    for role in ROLES:
        gcloud("projects", "add-iam-policy-binding", project, f"--member=serviceAccount:{member}", f"--role={role}", "--condition=None")
    condition = f"assertion.repository_id == '{number}' && {when} && assertion.workflow_ref.contains('/.github/workflows/{workflow}@')"
    where = (f"--workload-identity-pool={pool}", "--location=global", here)
    if gcloud("iam", "workload-identity-pools", "describe", pool, "--location=global", here, check=False) is None:
        gcloud("iam", "workload-identity-pools", "create", pool, "--location=global", here)
    held = gcloud("iam", "workload-identity-pools", "providers", "describe", provider, *where, "--format=value(attributeCondition)", check=False)
    if held is None:
        gcloud("iam", "workload-identity-pools", "providers", "create-oidc", provider, *where,
               "--issuer-uri=https://token.actions.githubusercontent.com",
               "--attribute-mapping=google.subject=assertion.sub,attribute.repository_id=assertion.repository_id",
               f"--attribute-condition={condition}")
    elif held != condition:
        raise SystemExit(f"The provider {provider} is there with another condition: {held}")
    pools = f"projects/{project_number}/locations/global/workloadIdentityPools/{pool}"
    gcloud("iam", "service-accounts", "add-iam-policy-binding", member, here, "--role=roles/iam.workloadIdentityUser",
           f"--member=principalSet://iam.googleapis.com/{pools}/attribute.repository_id/{number}")
    for secret, value in ((f"{prefix}_WORKLOAD_IDENTITY_PROVIDER", f"{pools}/providers/{provider}"),
                          (f"{prefix}_SERVICE_ACCOUNT", member), (site_secret, site)):
        run("gh", "secret", "set", secret, "--repo", repository, secret=value)
        print(f"{secret}: set on {repository}")


def main():
    if len(sys.argv) != 4 or not re.fullmatch(r"[\w.-]+/[\w.-]+", sys.argv[1]):
        raise SystemExit(__doc__)
    repository, project, site = sys.argv[1:]
    number = run("gh", "api", f"repos/{repository}", "--jq", ".id")
    name = repository.split("/")[1].lower()
    gcloud("services", "enable", "iam.googleapis.com", "iamcredentials.googleapis.com", "sts.googleapis.com", f"--project={project}")
    project_number = gcloud("projects", "describe", project, "--format=value(projectNumber)")
    for target in (site, f"{site}-preview"):
        add_site(project, target)
    known = (repository, number, project, project_number)
    sign_in(*known, f"{site}-preview", name, "github-preview", "assertion.event_name == 'push' && assertion.ref == 'refs/heads/main'",
            "preview.yml", "PREVIEW", "PREVIEW_SITE")
    sign_in(*known, site, name, "github", "assertion.ref_type == 'tag' && assertion.ref.startsWith('refs/tags/release-')",
            "release.yml", "GCP", "HOSTING_SITE")


main()

# SCIM ( with Active Directory ) Example

These are simple instructions to setup SCIM provisioning with Active Directory
(Azure Active Directory is used below, but any other setup should be similar).

1. Run the [enterprise server](../../../enterprise/packages/server/README.md)
   using `npm run server:start:enterprise` or `enterprise/Dockerfile-server`.
   Make sure directory provisioning is enabled (i.e.
   `PL_PROVISIONING_BACKEND=directory` and `PL_DIRECTORY_PROVIDERS=scim`).
2. Go to your organization's settings in Padloc and enable Directory Sync. Take
   note of the `Tenant URL` and `Secret Token` values, as you'll need them in
   step 5.
3. To let this directory manage accounts across the entire server, set
   `PL_PROVISIONING_DIRECTORY_TRUSTED_ORG_IDS` to the organization ID at the end
   of the tenant URL and restart the server. Skip this step for
   organization-only membership and group synchronization.
4. In your Active Directory, create a new Enterprise application (you can name
   id "Padloc", for example) and choose Automatic provisioning.
5. Enter the proper `Tenant URL` and `Secret Token` values you got from step 2.
6. Test the connection, it should pass.

That is it. You can now optionally try "Provision on demand" to manually
provision some user, or simply "Start provisioning" to get it automatically
synchronizing values every X minutes, depending on your setup.

**NOTE:** If you'd like to setup Google Workspaces provisioning instead, there's
a way which doesn't support groups, and requires the first login from the Google
console, if you're self-hosting and don't mind changing your local code. You can
read more about it at https://github.com/padloc/padloc/pull/456

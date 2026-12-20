// Run by macOS osascript. Keep the password out of command text and process arguments.
ObjC.import('Foundation');
ObjC.import('Security');

function run([operation, account]) {
  const query = $.NSMutableDictionary.alloc.init;
  query.setObjectForKey($.kSecClassGenericPassword, $.kSecClass);
  query.setObjectForKey($('Studio'), $.kSecAttrService);
  query.setObjectForKey($(account), $.kSecAttrAccount);
  let status;
  if (operation === 'save') {
    const value = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    const changes = $.NSMutableDictionary.alloc.init;
    changes.setObjectForKey(value, $.kSecValueData);
    status = $.SecItemUpdate(query, changes);
    if (status === -25300) {
      query.addEntriesFromDictionary(changes);
      status = $.SecItemAdd(query, null);
    }
  } else if (operation === 'forget') {
    status = $.SecItemDelete(query);
    if (status === -25300) return;
  } else {
    const result = Ref();
    query.setObjectForKey($.kCFBooleanTrue, $.kSecReturnData);
    status = $.SecItemCopyMatching(query, result);
    if (status === -25300) return;
    if (!status) return ObjC.unwrap($.NSString.alloc.initWithDataEncoding(result[0], $.NSUTF8StringEncoding));
  }
  if (status) throw Error('Keychain unavailable.');
}
